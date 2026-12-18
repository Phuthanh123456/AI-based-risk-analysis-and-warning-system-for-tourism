"""Cache Google's public certificates, never credentials or verified identities."""
from threading import local

import requests
from cachecontrol import CacheControl
from cachecontrol.cache import DictCache
from google.auth.transport.requests import Request


_certificates = DictCache()
_thread = local()


class _VerificationRequest(Request):
    def __call__(self, url, method="GET", body=None, headers=None, timeout=None, **kwargs):
        # google-auth otherwise waits up to 120 seconds for certificates.
        # Keep a separate Session per thread while sharing the HTTP cache;
        # CacheControl respects Google's expiry and revalidation headers.
        return super().__call__(
            url, method=method, body=body, headers=headers, timeout=5, **kwargs
        )


def get_verification_request():
    if not hasattr(_thread, "request"):
        session = CacheControl(requests.Session(), cache=_certificates)
        _thread.request = _VerificationRequest(session=session)
    return _thread.request
