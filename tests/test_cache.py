from concurrent.futures import ThreadPoolExecutor
from threading import Event

import fakeredis
import pytest
import redis

from src.api.cache import RedisBackend, TTLCache


def test_lru_has_a_hard_limit_even_when_every_entry_is_fresh():
    cache = TTLCache("bounded-test", 3, 60, backend=RedisBackend(), clock=lambda: 100)
    for key in "abc":
        cache[key] = {"ts": 100, "response": key}
    assert cache["a"]["response"] == "a"
    cache["d"] = {"ts": 100, "response": "d"}
    assert len(cache) == 3 and cache.get("b") is None
    assert set(cache) == {"a", "c", "d"}


def test_expiry_and_copying_do_not_mutate_or_extend_source_data():
    now = [100]
    cache = TTLCache("expiry-test", 2, 10, backend=RedisBackend(), clock=lambda: now[0])
    entry = {"ts": 100, "response": {"risk": 0}}
    cache["a"] = entry
    entry["response"]["risk"] = 9
    cache["a"]["response"]["risk"] = 8
    assert cache["a"]["response"]["risk"] == 0
    now[0] = 111
    assert cache.get("a") is None
    cache["stale"] = entry
    assert len(cache) == 0


def test_lru_also_bounds_payload_bytes_and_rejects_future_dated_entries():
    cache = TTLCache("byte-test", 100, 60, maxbytes=110, backend=RedisBackend(), clock=lambda: 100)
    for key in range(20):
        cache[key] = {"ts": 100, "response": "x" * 20}
    assert len(cache) < 100 and cache.bytes <= 110
    cache["future"] = {"ts": 1000, "response": "invalid age"}
    assert cache.get("future") is None
    cache.clear()
    assert cache.bytes == 0


def test_redis_shares_data_between_workers_without_renewing_its_age():
    client = fakeredis.FakeRedis(decode_responses=True)
    now = [100]
    one = TTLCache("shared-test", 2, 30, backend=RedisBackend(client), clock=lambda: now[0])
    two = TTLCache("shared-test", 2, 30, backend=RedisBackend(client), clock=lambda: now[0])
    one["location"] = {"ts": 100, "response": {"weather": 0}}
    now[0] = 120
    assert two["location"]["response"] == {"weather": 0}
    assert two.metrics["redis_hits"] == 1
    # Clearing one process does not flush another application's Redis keys.
    one.clear()
    assert two["location"]["ts"] == 100
    now[0] = 131
    assert one.get("location") is None and two.get("location") is None


def test_short_negative_ttl_survives_redis_promotion():
    client = fakeredis.FakeRedis(decode_responses=True)
    now = [100]
    kwargs = dict(ttl_for=lambda entry: 30 if entry.get("unavailable") else 600, clock=lambda: now[0])
    one = TTLCache("negative-test", 2, 600, backend=RedisBackend(client), **kwargs)
    two = TTLCache("negative-test", 2, 600, backend=RedisBackend(client), **kwargs)
    one["a"] = {"ts": 100, "unavailable": True}
    now[0] = 129
    assert two["a"]["unavailable"] is True
    now[0] = 131
    assert two.get("a") is None


def test_redis_failure_uses_l1_and_opens_a_circuit_instead_of_repeated_timeouts():
    class Unavailable:
        calls = 0

        def get(self, key):
            self.calls += 1
            raise redis.ConnectionError("provider unavailable")

    remote = Unavailable()
    backend = RedisBackend(remote)
    cache = TTLCache("outage-test", 2, 60, backend=backend, clock=lambda: 100)
    assert cache.get("cold") is None
    cache["warm"] = {"ts": 100, "response": "works"}
    assert cache["warm"]["response"] == "works"
    assert cache.get("another") is None
    assert remote.calls == 1 and backend.errors == 1


def test_invalid_or_oversized_entries_are_never_served():
    client = fakeredis.FakeRedis(decode_responses=True)
    backend = RedisBackend(client)
    cache = TTLCache("invalid-test", 2, 60, backend=backend, clock=lambda: 100)
    client.set(backend.key(cache.namespace, "invalid"), '{"ts":"bad"}')
    assert cache.get("invalid") is None
    cache["large"] = {"ts": 100, "response": "x" * 512_001}
    cache["nan"] = {"ts": 100, "response": float("nan")}
    assert len(cache) == 0


def test_identical_provider_calls_share_work_and_errors_can_be_retried():
    cache = TTLCache("flight-test", 2, 60, backend=RedisBackend())
    started, release = Event(), Event()
    calls = []

    def load():
        calls.append(True)
        started.set()
        assert release.wait(3)
        return {"value": 0}

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(cache.get_or_load, "same", load) for _ in range(8)]
        assert started.wait(2)
        release.set()
        assert all(future.result() == {"value": 0} for future in futures)
    assert len(calls) == 1
    with pytest.raises(ValueError):
        cache.get_or_load("failed", lambda: (_ for _ in ()).throw(ValueError("failure")))
    assert cache.get_or_load("failed", lambda: "recovered") == "recovered"


def test_trip_key_preserves_origins_and_purpose():
    from src.api.app import _trip_cache_key
    assert _trip_cache_key("Hanoi", 21.0001, 105.8, "family") != _trip_cache_key("Hanoi", 21.0002, 105.8, "family")
    assert _trip_cache_key("Hanoi", 21, 105.8, "family") != _trip_cache_key("Hanoi", 21, 105.8, "solo")


def test_cache_metrics_are_admin_only(client, auth_headers):
    assert client.get("/api/admin/cache").status_code == 401
    assert client.get("/api/admin/cache", headers=auth_headers).status_code == 403
