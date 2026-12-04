# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Choose the HTTP transport.

Task: decide how the provider's model calls reach the network. `http_provider` sends through the
`HttpTransport` it is given; without one it uses `stdlib_transport()`, the standard library's
`http.client`, which opens a connection only when a model call is made, to the base URL the caller
gave. Pass `stdlib_transport()` explicitly to say so in the code, or any transport of your own
(a recorded one in tests). Python only: the reference uses the platform's `fetch`.
Guide: python/provider-http/README.md, "Bring your own endpoint".
"""

from lugos.core import AbortController, HttpRequest, HttpTransport
from lugos.provider_http import http_provider, stdlib_transport
from lugos.testing import OfflineAsyncTestCase


class ChooseTheHttpTransportTest(OfflineAsyncTestCase):
    """Choose the HTTP transport."""

    async def test_standard_library_transport(self) -> None:
        """given the standard-library transport passed explicitly, when the provider and a model
        are built, then nothing is sent; a request of a scheme other than http or https raises
        ValueError before any connection
        """
        transport: HttpTransport = stdlib_transport()
        provider = http_provider(
            base_url="https://inference.example.invalid/v1",
            transport=transport,
            api_key=lambda _signal: "key",
        )
        model = provider.chat("small")
        self.assertEqual(model.id, "openai-compatible:small")
        with self.assertRaises(ValueError):
            await transport.send(
                HttpRequest(url="ftp://files.example.invalid/a"), AbortController().signal
            )
