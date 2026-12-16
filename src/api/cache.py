"""Bounded process caches with optional, best-effort Redis persistence.

Only public provider/assessment data belongs here. Never cache auth responses.
Redis I/O is synchronous: async callers must use asyncio.to_thread.
"""
from collections import OrderedDict
from collections.abc import MutableMapping
from concurrent.futures import Future
from copy import deepcopy
import hashlib
import json
import logging
import math
import os
from pathlib import Path
from threading import Lock, RLock
import time

import redis
from redis.backoff import NoBackoff
from redis.retry import Retry


logger = logging.getLogger(__name__)
_registry = []
_model = Path(__file__).resolve().parents[2] / "src/integrations/weather/weather_risk_v5_classifier.pkl"
_version = hashlib.sha256(_model.read_bytes()).hexdigest()[:12]


class RedisBackend:
    def __init__(self, client=None):
        self.client = client
        self.until = 0.0
        self.lock = Lock()
        self.namespace = os.getenv("CACHE_NAMESPACE", "vietjourney:v2") + ":" + _version
        url = os.getenv("REDIS_URL", "").strip()
        if client is None and url:
            try:
                self.client = redis.Redis.from_url(
                    url, socket_connect_timeout=.25, socket_timeout=.25,
                    max_connections=8, retry=Retry(NoBackoff(), 0),
                    decode_responses=True,
                )
            except (ValueError, redis.RedisError):
                logger.warning("Redis configuration unavailable; using bounded local caches")
        self.errors = 0

    def key(self, namespace, key):
        # Coordinates and search text do not appear in Redis key names.
        return f"{self.namespace}:{namespace}:{hashlib.sha256(str(key).encode()).hexdigest()}"

    def call(self, command, *args, **kwargs):
        if self.client is None or time.monotonic() < self.until:
            return None
        # During an outage allow one probe, rather than blocking every caller.
        if not self.lock.acquire(blocking=False):
            return None
        try:
            return getattr(self.client, command)(*args, **kwargs)
        except (redis.RedisError, OSError, ValueError):
            self.until = time.monotonic() + 30
            self.errors += 1
            logger.warning("Redis unavailable; using bounded local caches for 30 seconds")
            return None
        finally:
            self.lock.release()


_redis = RedisBackend()


class TTLCache(MutableMapping):
    """LRU map of legacy {ts, ...} entries, with an absolute expiry.

    clear() clears this process's L1 only; it never flushes the Redis database.
    Remote promotion retains the original timestamp, so it cannot renew data.
    """
    def __init__(self, namespace, maxsize, ttl, *, ttl_for=None, backend=None, clock=None, maxbytes=2_000_000):
        self.namespace, self.maxsize, self.ttl = namespace, maxsize, ttl
        self.ttl_for = ttl_for or (lambda entry: ttl)
        self.backend = backend if backend is not None else _redis
        self.clock = clock or time.time
        self.entries = OrderedDict()
        self.sizes, self.bytes, self.maxbytes = {}, 0, maxbytes
        self.lock = RLock()
        self.flights = {}
        self.metrics = dict(local_hits=0, redis_hits=0, misses=0, evictions=0, coalesced=0)
        _registry.append(self)

    def _remaining(self, entry):
        try:
            age = self.clock() - float(entry["ts"])
            if not math.isfinite(age) or age < -5:
                return 0
            return min(self.ttl, self.ttl_for(entry)) - max(0, age)
        except (ValueError, TypeError, KeyError):
            return 0

    def _local_set(self, key, entry):
        size = len(json.dumps(entry, ensure_ascii=False, allow_nan=False).encode())
        if size > self.maxbytes:
            return
        with self.lock:
            for expired in [k for k, value in self.entries.items() if self._remaining(value) <= 0]:
                self.entries.pop(expired)
                self.bytes -= self.sizes.pop(expired)
            self.bytes -= self.sizes.pop(key, 0)
            self.entries[key] = deepcopy(entry)
            self.sizes[key] = size
            self.bytes += size
            self.entries.move_to_end(key)
            while len(self.entries) > self.maxsize or self.bytes > self.maxbytes:
                evicted, _ = self.entries.popitem(last=False)
                self.bytes -= self.sizes.pop(evicted)
                self.metrics["evictions"] += 1

    def __getitem__(self, key):
        with self.lock:
            entry = self.entries.get(key)
            if entry is not None and self._remaining(entry) > 0:
                self.entries.move_to_end(key)
                self.metrics["local_hits"] += 1
                return deepcopy(entry)
            self.entries.pop(key, None)
            self.bytes -= self.sizes.pop(key, 0)
        encoded = self.backend.call("get", self.backend.key(self.namespace, key))
        if encoded and len(encoded) <= 512_000:
            try:
                entry = json.loads(encoded)
                if isinstance(entry, dict) and self._remaining(entry) > 0:
                    self._local_set(key, entry)
                    self.metrics["redis_hits"] += 1
                    return deepcopy(entry)
            except (ValueError, TypeError):
                pass
        self.metrics["misses"] += 1
        raise KeyError(key)

    def __setitem__(self, key, entry):
        remaining = self._remaining(entry)
        if remaining <= 0:
            return
        try:
            encoded = json.dumps(entry, ensure_ascii=False, allow_nan=False)
        except (ValueError, TypeError):
            return
        if len(encoded.encode()) > min(512_000, self.maxbytes):
            return
        self._local_set(key, entry)
        self.backend.call("set", self.backend.key(self.namespace, key), encoded, px=max(1, math.ceil(remaining * 1000)))

    def __delitem__(self, key):
        with self.lock:
            self.entries.pop(key, None)
            self.bytes -= self.sizes.pop(key, 0)
        self.backend.call("delete", self.backend.key(self.namespace, key))

    def __iter__(self):
        with self.lock:
            return iter(list(self.entries))

    def __len__(self):
        with self.lock:
            return len(self.entries)

    def clear(self):
        with self.lock:
            self.entries.clear()
            self.sizes.clear()
            self.bytes = 0

    def get_or_load(self, key, loader, *, cache_if=lambda value: True):
        """Share one provider call per key in this process, without caching errors."""
        cached = self.get(key)
        if cached is not None:
            return cached["response"]
        with self.lock:
            future = self.flights.get(key)
            owner = future is None
            if owner:
                future = self.flights[key] = Future()
            else:
                self.metrics["coalesced"] += 1
        if not owner:
            return deepcopy(future.result())
        try:
            cached = self.get(key)
            result = cached["response"] if cached else loader()
            if cached is None and cache_if(result):
                self[key] = {"ts": self.clock(), "response": result}
            future.set_result(deepcopy(result))
            return result
        except BaseException as exc:
            future.set_exception(exc)
            raise
        finally:
            with self.lock:
                self.flights.pop(key, None)


def cache_metrics():
    return {"redis_configured": _redis.client is not None, "redis_errors": _redis.errors,
            "caches": {cache.namespace: {**cache.metrics, "size": len(cache), "maxsize": cache.maxsize,
                                         "serialized_bytes": cache.bytes, "max_serialized_bytes": cache.maxbytes}
                       for cache in _registry}}
