import json
from email.utils import formatdate
from io import BytesIO

import pytest
import requests
from cachecontrol import CacheControl
from cachecontrol.cache import DictCache
from google.auth.exceptions import TransportError
from urllib3.response import HTTPResponse

from src.api.google_verification import _VerificationRequest


def test_certificates_are_cached_until_google_requires_revalidation(monkeypatch):
    calls = []
    max_age = "3600"
    content = json.dumps({"test-key": "test-certificate"}).encode()

    class ResponseBody(BytesIO):
        # Real http.client bodies close after consuming Content-Length.
        def read(self, amount=-1):
            data = super().read(amount)
            if self.tell() == len(content):
                self.close()
            return data

    def send(adapter, request, *args, **kwargs):
        calls.append(request.url)
        return adapter.build_response(request, HTTPResponse(
            body=ResponseBody(content),
            headers={"Cache-Control": f"public, max-age={max_age}", "Date": formatdate(usegmt=True), "Content-Length": str(len(content))},
            status=200, preload_content=False,
        ))

    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", send)
    with CacheControl(requests.Session(), cache=DictCache()) as session:
        request = _VerificationRequest(session=session)
        first = request("https://certificates.example.test/keys")
        assert request("https://certificates.example.test/keys").data == first.data
        assert len(calls) == 1
        # Expired/no-cache responses must be fetched again; never keep keys
        # indefinitely across Google's signing-key rotations.
        max_age = "0"
        request("https://certificates.example.test/rotated")
        request("https://certificates.example.test/rotated")
        assert len(calls) == 3


def test_google_certificate_timeout_is_bounded(monkeypatch):
    def request(*args, **kwargs):
        assert kwargs["timeout"] == 5
        raise requests.exceptions.Timeout("certificate provider stalled")

    session = requests.Session()
    monkeypatch.setattr(session, "request", request)
    with session, pytest.raises(TransportError):
        _VerificationRequest(session=session)("https://certificates.example.test/keys", timeout=120)


@pytest.mark.parametrize("error,status", [(TransportError("timeout"), 503), (ValueError("invalid token"), 401)])
def test_google_verification_errors_end_the_login_request(client, monkeypatch, error, status):
    from google.oauth2 import id_token

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "expected-audience")

    def verify(credential, request, audience):
        assert credential == "test"
        assert isinstance(request, _VerificationRequest)
        assert audience == "expected-audience"
        raise error

    monkeypatch.setattr(id_token, "verify_oauth2_token", verify)
    response = client.post("/api/auth/google", json={"credential": "test"})
    assert response.status_code == status
    assert "token" not in response.json()
