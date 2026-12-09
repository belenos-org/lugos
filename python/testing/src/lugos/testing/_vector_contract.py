# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runner-agnostic contract suite for `VectorPort` adapters, as the reference's.

It follows ADR 0004, sections 1 and 3. A case raises `AssertionError` naming the broken rule;
the cases import no test runner.
"""

import asyncio
import inspect
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence

from lugos.core import Filter, JsonValue, LugosError, VectorPort, VectorRecord

from ._contracts import ContractCase
from ._vectors import DocumentPageShape, ListableVectorPortShape, ListedDocumentShape

_X = (1.0, 0.0, 0.0)


def _chunk(
    id: str,
    vector: Sequence[float],
    metadata: Mapping[str, JsonValue] | None = None,
    content: str | None = None,
) -> VectorRecord:
    return VectorRecord(
        id=id,
        document_id=id.split("#")[0],
        content=f"content of {id}" if content is None else content,
        metadata={} if metadata is None else metadata,
        vector=vector,
    )


def _same(what: str, actual: object, expected: object) -> None:
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


async def _store(port: VectorPort, records: Sequence[VectorRecord]) -> None:
    """Write `records` grouped by document, each with the fingerprint `<document_id>-v1`."""
    documents: dict[str, list[VectorRecord]] = {}
    for record in records:
        documents.setdefault(record.document_id, []).append(record)
    for document_id, chunks in documents.items():
        await port.replace_document(document_id, f"{document_id}-v1", chunks)


async def _ids(port: VectorPort, filter: Filter, top_k: int = 100) -> list[str]:
    return [hit.id for hit in await port.query(_X, top_k, filter)]


def vector_port_contract(
    make_port: Callable[[], VectorPort | Awaitable[VectorPort]],
) -> list[ContractCase]:
    """Return the `VectorPort` contract cases.

    `make_port()` returns a fresh, empty port of 3-dimensional vectors; each case calls it once.
    A case that checks atomicity starts `replace_document` as a task and lets it run up to its
    first suspension before it queries, as the reference's call runs up to its first `await`.
    """

    async def port() -> VectorPort:
        made = make_port()
        return await made if inspect.isawaitable(made) else made

    tenants = [
        _chunk("pub-a#0", _X, {"status": "published", "tenant": "a"}),
        _chunk("draft-a#0", _X, {"status": "draft", "tenant": "a"}),
        _chunk("pub-b#0", _X, {"status": "published", "tenant": "b"}),
    ]

    def filtered(filter: Filter, expected: list[str]) -> Callable[[], Awaitable[None]]:
        async def run() -> None:
            made = await port()
            await _store(made, tenants)
            _same(f"ids for {filter!r}", await _ids(made, filter), expected)
            everything = sorted(await _ids(made, []))
            _same("ids for an empty filter", everything, ["draft-a#0", "pub-a#0", "pub-b#0"])

        return run

    async def strict() -> None:
        made = await port()
        await _store(
            made,
            [
                _chunk("none#0", _X),
                _chunk("null#0", _X, {"reviewer": None}),
                _chunk("rank#0", _X, {"rank": 1}),
                _chunk("flag#0", _X, {"flag": False}),
            ],
        )
        expected: list[tuple[Filter, list[str]]] = [
            ([{"reviewer": None}], ["null#0"]),
            ([{"rank": "1"}], []),
            ([{"rank": 1}], ["rank#0"]),
            ([{"flag": None}], []),
            ([{"flag": False}], ["flag#0"]),
            ([{"toString": None}], []),
            # Python's `True == 1` and `False == 0`: a boolean is never a number.
            ([{"rank": True}], []),
            ([{"flag": 0}], []),
        ]
        for filter, want in expected:
            _same(f"ids for {filter!r}", await _ids(made, filter), want)

    async def replace() -> None:
        made = await port()
        old = [_chunk(f"doc#{index}", _X, {}, f"old {index}") for index in range(3)]
        await _store(made, [*old, _chunk("other#0", _X)])

        async def contents() -> list[str]:
            hits = await made.query(_X, 100, [])
            return sorted(hit.content for hit in hits if hit.document_id == "doc")

        new = [_chunk("doc#0", _X, {}, "new 0")]
        replacing = asyncio.ensure_future(made.replace_document("doc", "doc-v2", new))
        await asyncio.sleep(0)
        during = await contents()
        await replacing
        if during not in (["old 0", "old 1", "old 2"], ["new 0"]):
            raise AssertionError(f"a query during replace_document saw {during!r}, neither version")
        _same("contents after replace_document", await contents(), ["new 0"])
        _same("ids of the other document", sorted(await _ids(made, [])), ["doc#0", "other#0"])

    async def fingerprint() -> None:
        made = await port()
        _same("unknown fingerprint", await made.fingerprint("doc"), None)
        await _store(made, [_chunk("doc#0", _X)])
        _same("first fingerprint", await made.fingerprint("doc"), "doc-v1")
        await made.replace_document("doc", "doc-v2", [])
        _same("replaced fingerprint", await made.fingerprint("doc"), "doc-v2")
        await made.delete_document("doc")
        _same("deleted fingerprint", await made.fingerprint("doc"), None)

    async def delete() -> None:
        made = await port()
        await _store(made, [_chunk("doc#0", _X), _chunk("doc#1", _X), _chunk("other#0", _X)])
        await made.delete_document("doc")
        await made.delete_document("unknown")
        _same("ids after delete_document", await _ids(made, []), ["other#0"])

    async def query() -> None:
        made = await port()
        published = {"status": "published"}
        records = [
            _chunk("b#0", _X, published),
            _chunk("c#0", (0.0, 1.0, 0.0), published),
            _chunk("d#0", (0.6, 0.8, 0.0), published),
            _chunk("a#0", _X, published),
            _chunk("z#0", _X, {"status": "draft"}),
        ]
        await _store(made, records)
        hits = list(await made.query(_X, 10, [published]))
        _same("ids by similarity", [hit.id for hit in hits], ["a#0", "b#0", "d#0", "c#0"])
        by_id = {record.id: record for record in records}
        for index, hit in enumerate(hits):
            record = by_id[hit.id]
            fields = (hit.id, hit.document_id, hit.content, hit.metadata)
            stored = (record.id, record.document_id, record.content, record.metadata)
            _same(f"fields of {hit.id}", fields, stored)
            if index > 0 and hit.similarity > hits[index - 1].similarity:
                raise AssertionError(f"similarity increases at {hit.id}")
        _same("ids for top_k 3", await _ids(made, [published], 3), ["a#0", "b#0", "d#0"])
        _same("ids for top_k 1 of drafts", await _ids(made, [{"status": "draft"}], 1), ["z#0"])

    return [
        ContractCase(
            name="filter: a query returns only hits whose metadata satisfies every clause",
            run=filtered([{"status": "published"}, {"tenant": "a"}], ["pub-a#0"]),
        ),
        ContractCase(
            name="filter: conflicting clauses on one key return nothing",
            run=filtered([{"status": "published"}, {"status": "draft"}], []),
        ),
        ContractCase(
            name="filter: a missing key never matches, not even null, and values compare strictly",
            run=strict,
        ),
        ContractCase(
            name="replaceDocument: the old chunks disappear and the new ones appear together",
            run=replace,
        ),
        ContractCase(
            name="fingerprint: is the last one stored, and undefined for an unknown or deleted"
            " document",
            run=fingerprint,
        ),
        ContractCase(
            name="deleteDocument: removes every chunk of the document, and only those", run=delete
        ),
        ContractCase(
            name="query: returns at most topK hits, filtered first, by similarity descending,"
            " equal similarities by id",
            run=query,
        ),
    ]


_STORED = ("a", "b", "c", "d", "e", "f", "g")


def listable_vector_port_contract(
    make_port: Callable[[], ListableVectorPortShape | Awaitable[ListableVectorPortShape]],
) -> list[ContractCase]:
    """Return the listable vector port contract cases (ADR 0020, section 7).

    Each case stores seven documents, `d` twice, and pages through them with `limit` 2; after the
    first page it deletes the last document listed, which the cursor may name, and one not listed
    yet. Every other document is listed exactly once, with the fingerprint it was last stored
    with, in three pages of two, and the one deleted before its page is not. `make_port()` returns
    a fresh, empty port of 3-dimensional vectors; each case calls it once.
    """
    # Beyond the summary above: a page holds at most `limit` documents (pages of 1, then 3, on one
    # port in one case) and every page but the last has a cursor, and a limit of 0, 1,001 or 1.5
    # raises `config_invalid`, on an empty port and on a full one.

    async def made() -> ListableVectorPortShape:
        port = make_port()
        return await port if inspect.isawaitable(port) else port

    async def paging(
        limit: int = 2, port: ListableVectorPortShape | None = None
    ) -> tuple[list[DocumentPageShape], list[ListedDocumentShape], list[str]]:
        port = await made() if port is None else port
        await _store(port, [_chunk(f"{id}#0", _X) for id in _STORED])
        await port.replace_document("d", "d-v2", [_chunk("d#0", _X)])
        pages = [await port.list_documents(limit)]
        first = [item["document_id"] for item in pages[0]["items"]]
        gone = next((id for id in _STORED if id not in first), "")
        for id in (first[-1] if first else "", gone):
            await port.delete_document(id)
        cursor = pages[0].get("cursor")
        while cursor is not None and len(pages) < 20:
            pages.append(await port.list_documents(limit, cursor))
            cursor = pages[-1].get("cursor")
        items = [item for page in pages for item in page["items"]]
        return pages, items, [id for id in _STORED if id != gone]

    def bounded(pages: list[DocumentPageShape], limit: int = 2) -> None:
        # At most `limit` per page, and a cursor on every page but the last, so the paging ended.
        shape = [(len(page["items"]) <= limit, "cursor" in page) for page in pages]
        want = [(True, index < len(pages) - 1) for index in range(len(pages))]
        _same(f"pages (within limit {limit}, cursor)", shape, want)

    async def at_most() -> None:
        bounded((await paging())[0])

    async def limits() -> None:
        port = await made()
        for limit in (1, 3):
            pages, items, listed = await paging(limit, port)
            bounded(pages, limit)
            _same(f"listed ids at limit {limit}", sorted(i["document_id"] for i in items), listed)

    async def refused() -> None:
        port = await made()
        invalid: tuple[int, ...] = (0, 1_001, json.loads("1.5"))
        for cursor in (None, "a"):
            if cursor:
                await _store(port, [_chunk(f"{id}#0", _X) for id in _STORED])
            for limit in invalid:
                try:
                    page = await port.list_documents(limit, cursor)
                except LugosError as error:
                    page = error.code
                if page != "config_invalid":
                    raise AssertionError(f"limit {limit}: gave {page!r}")

    async def once() -> None:
        _, items, _ = await paging()
        ids = [item["document_id"] for item in items]
        _same("listed ids", len(ids), len(set(ids)))

    async def every() -> None:
        _, items, listed = await paging()
        _same("listed ids", sorted({item["document_id"] for item in items}), listed)

    async def fingerprints() -> None:
        _, items, listed = await paging()
        got = sorted(f"{item['document_id']}:{item['fingerprint']}" for item in items)
        _same("fingerprints", got, [f"{id}:{id}-v{2 if id == 'd' else 1}" for id in listed])

    cases = [
        ("a page holds at most limit documents, and only the last page has no cursor", at_most),
        ("no document is listed twice across the pages", once),
        (
            "every document present for the whole paging is listed, and one deleted before its"
            " page is not",
            every,
        ),
        ("each document is listed with the fingerprint it was last stored with", fingerprints),
        (
            "with limits 1 and 3 too, a page holds at most limit documents, only the last page has"
            " no cursor, and every document is listed once",
            limits,
        ),
        (
            "a limit of 0, 1,001 or 1.5 rejects with a LugosError coded config_invalid before any"
            " read",
            refused,
        ),
    ]
    return [ContractCase(name=f"listDocuments: {name}", run=run) for name, run in cases]
