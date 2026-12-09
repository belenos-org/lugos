// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The runner-agnostic contract suite of the vector port (ADR 0004, sections 1 and 3). Filters and
//! metadata are written in the reference's JSON form, so that a case reads as the reference's
//! does.

use crate::contracts::{ContractCase, same};
use crate::prompt_contract::config_invalid;
use crate::store_contracts::{case, from_json, text};
use crate::vectors::{
    DocumentListQueryShape, DocumentPageShape, ListableVectorPortShape, ListedDocumentShape,
};
use futures::future::poll_fn;
use lugos_core::{BoxError, Filter, VectorDocument, VectorPort, VectorQuery, VectorRecord};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::future::Future;
use std::sync::Arc;
use std::task::Poll;

const X: [f64; 3] = [1.0, 0.0, 0.0];

fn chunk(id: &str, vector: &[f64], metadata: &Value) -> Result<VectorRecord, String> {
    chunk_with(id, vector, metadata, &format!("content of {id}"))
}

fn chunk_with(
    id: &str,
    vector: &[f64],
    metadata: &Value,
    content: &str,
) -> Result<VectorRecord, String> {
    Ok(VectorRecord {
        id: id.to_owned(),
        document_id: id.split('#').next().unwrap_or(id).to_owned(),
        content: content.to_owned(),
        metadata: from_json(metadata.clone())?,
        vector: vector.to_vec(),
    })
}

fn document(document_id: &str, fingerprint: &str, chunks: Vec<VectorRecord>) -> VectorDocument {
    VectorDocument {
        document_id: document_id.to_owned(),
        fingerprint: fingerprint.to_owned(),
        chunks,
    }
}

/// Stores `records` grouped by document, each with the fingerprint `<documentId>-v1`.
async fn store<S: VectorPort>(port: &S, records: Vec<VectorRecord>) -> Result<(), String> {
    let mut documents: Vec<(String, Vec<VectorRecord>)> = Vec::new();
    for record in records {
        match documents.iter_mut().find(|(id, _)| *id == record.document_id) {
            Some((_, chunks)) => chunks.push(record),
            None => documents.push((record.document_id.clone(), vec![record])),
        }
    }
    for (id, chunks) in documents {
        port.replace_document(document(&id, &format!("{id}-v1"), chunks)).await.map_err(text)?;
    }
    Ok(())
}

async fn ids<S: VectorPort>(port: &S, filter: &Value, top_k: usize) -> Result<Vec<String>, String> {
    let filter: Filter = from_json(filter.clone())?;
    let query = VectorQuery { vector: X.to_vec(), top_k, filter };
    Ok(port.query(query).await.map_err(text)?.into_iter().map(|hit| hit.id).collect())
}

fn sorted(mut names: Vec<String>) -> Vec<String> {
    names.sort();
    names
}

fn names(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

fn tenants() -> Result<Vec<VectorRecord>, String> {
    Ok(vec![
        chunk("pub-a#0", &X, &json!({ "status": "published", "tenant": "a" }))?,
        chunk("draft-a#0", &X, &json!({ "status": "draft", "tenant": "a" }))?,
        chunk("pub-b#0", &X, &json!({ "status": "published", "tenant": "b" }))?,
    ])
}

fn filtering<S: VectorPort + 'static>(
    filter: Value,
    expected: &'static [&'static str],
) -> impl Fn(S) -> std::pin::Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync
{
    move |port: S| {
        let filter = filter.clone();
        Box::pin(async move {
            store(&port, tenants()?).await?;
            same(&format!("ids for {filter}"), &ids(&port, &filter, 100).await?, &names(expected))?;
            let all = sorted(ids(&port, &json!([]), 100).await?);
            same("ids for an empty filter", &all, &names(&["draft-a#0", "pub-a#0", "pub-b#0"]))
        })
    }
}

async fn strictly<S: VectorPort>(port: S) -> Result<(), String> {
    store(
        &port,
        vec![
            chunk("none#0", &X, &json!({}))?,
            chunk("null#0", &X, &json!({ "reviewer": null }))?,
            chunk("rank#0", &X, &json!({ "rank": 1 }))?,
            chunk("flag#0", &X, &json!({ "flag": false }))?,
        ],
    )
    .await?;
    let expected = [
        (json!([{ "reviewer": null }]), names(&["null#0"])),
        (json!([{ "rank": "1" }]), names(&[])),
        (json!([{ "rank": 1 }]), names(&["rank#0"])),
        // Numbers compare by value: a Rust adapter comparing JSON values with `==` fails here.
        (json!([{ "rank": 1.0 }]), names(&["rank#0"])),
        (json!([{ "flag": null }]), names(&[])),
        (json!([{ "flag": false }]), names(&["flag#0"])),
        (json!([{ "toString": null }]), names(&[])),
    ];
    for (filter, want) in expected {
        same(&format!("ids for {filter}"), &ids(&port, &filter, 100).await?, &want)?;
    }
    Ok(())
}

async fn contents<S: VectorPort>(port: &S) -> Result<Vec<String>, String> {
    let query = VectorQuery { vector: X.to_vec(), top_k: 100, filter: Vec::new() };
    let hits = port.query(query).await.map_err(text)?;
    Ok(sorted(hits.into_iter().filter(|hit| hit.document_id == "doc").map(|h| h.content).collect()))
}

async fn replace_atomically<S: VectorPort>(port: S) -> Result<(), String> {
    let mut records = Vec::new();
    for index in 0..3 {
        records.push(chunk_with(&format!("doc#{index}"), &X, &json!({}), &format!("old {index}"))?);
    }
    records.push(chunk("other#0", &X, &json!({}))?);
    store(&port, records).await?;
    let new = document("doc", "doc-v2", vec![chunk_with("doc#0", &X, &json!({}), "new 0")?]);
    // The replacement runs up to its first pending point, as the reference's call runs up to its
    // first `await`; the query runs there.
    let mut replacing = port.replace_document(new);
    let first = poll_fn(|context| Poll::Ready(replacing.as_mut().poll(context))).await;
    let during = contents(&port).await?;
    if let Poll::Ready(result) = first { result } else { replacing.await }.map_err(text)?;
    if during != names(&["old 0", "old 1", "old 2"]) && during != names(&["new 0"]) {
        return Err(format!("a query during replaceDocument saw {during:?}, neither version"));
    }
    same("contents after replaceDocument", &contents(&port).await?, &names(&["new 0"]))?;
    let all = sorted(ids(&port, &json!([]), 100).await?);
    same("ids of the other document", &all, &names(&["doc#0", "other#0"]))
}

async fn print<S: VectorPort>(port: &S) -> Result<Option<String>, String> {
    port.fingerprint("doc").await.map_err(text)
}

async fn fingerprints<S: VectorPort>(port: S) -> Result<(), String> {
    same("unknown fingerprint", &print(&port).await?, &None)?;
    store(&port, vec![chunk("doc#0", &X, &json!({}))?]).await?;
    same("first fingerprint", &print(&port).await?, &Some("doc-v1".to_owned()))?;
    port.replace_document(document("doc", "doc-v2", Vec::new())).await.map_err(text)?;
    same("replaced fingerprint", &print(&port).await?, &Some("doc-v2".to_owned()))?;
    port.delete_document("doc").await.map_err(text)?;
    same("deleted fingerprint", &print(&port).await?, &None)
}

async fn deletes<S: VectorPort>(port: S) -> Result<(), String> {
    let records = vec![
        chunk("doc#0", &X, &json!({}))?,
        chunk("doc#1", &X, &json!({}))?,
        chunk("other#0", &X, &json!({}))?,
    ];
    store(&port, records).await?;
    port.delete_document("doc").await.map_err(text)?;
    port.delete_document("unknown").await.map_err(text)?;
    same("ids after deleteDocument", &ids(&port, &json!([]), 100).await?, &names(&["other#0"]))
}

async fn ranks<S: VectorPort>(port: S) -> Result<(), String> {
    let published = json!({ "status": "published" });
    let records = vec![
        chunk("b#0", &X, &published)?,
        chunk("c#0", &[0.0, 1.0, 0.0], &published)?,
        chunk("d#0", &[0.6, 0.8, 0.0], &published)?,
        chunk("a#0", &X, &published)?,
        chunk("z#0", &X, &json!({ "status": "draft" }))?,
    ];
    store(&port, records.clone()).await?;
    let filter: Filter = from_json(json!([published]))?;
    let query = VectorQuery { vector: X.to_vec(), top_k: 10, filter };
    let hits = port.query(query).await.map_err(text)?;
    let order: Vec<String> = hits.iter().map(|hit| hit.id.clone()).collect();
    same("ids by similarity", &order, &names(&["a#0", "b#0", "d#0", "c#0"]))?;
    for (index, hit) in hits.iter().enumerate() {
        let record =
            records.iter().find(|r| r.id == hit.id).ok_or(format!("unknown hit {}", hit.id))?;
        let fields = (&hit.id, &hit.document_id, &hit.content, &hit.metadata);
        let stored = (&record.id, &record.document_id, &record.content, &record.metadata);
        same(&format!("fields of {}", hit.id), &fields, &stored)?;
        if index > 0 && hit.similarity > hits[index - 1].similarity {
            return Err(format!("similarity increases at {}", hit.id));
        }
    }
    same(
        "ids for topK 3",
        &ids(&port, &json!([published]), 3).await?,
        &names(&["a#0", "b#0", "d#0"]),
    )?;
    let drafts = ids(&port, &json!([{ "status": "draft" }]), 1).await?;
    same("ids for topK 1 of drafts", &drafts, &names(&["z#0"]))
}

/// The vector port contract cases. `make_port()` returns a fresh, empty port of 3-dimensional
/// vectors; each case calls it once. A case that needs a replacement in progress polls
/// `replace_document` once and queries before it completes.
pub fn vector_port_contract<S, F>(make_port: F) -> Vec<ContractCase>
where
    S: VectorPort + 'static,
    F: Fn() -> S + Send + Sync + 'static,
{
    let make = Arc::new(make_port);
    vec![
        case(
            "filter: a query returns only hits whose metadata satisfies every clause",
            &make,
            filtering(json!([{ "status": "published" }, { "tenant": "a" }]), &["pub-a#0"]),
        ),
        case(
            "filter: conflicting clauses on one key return nothing",
            &make,
            filtering(json!([{ "status": "published" }, { "status": "draft" }]), &[]),
        ),
        case(
            "filter: a missing key never matches, not even null, and values compare strictly",
            &make,
            strictly,
        ),
        case(
            "replaceDocument: the old chunks disappear and the new ones appear together",
            &make,
            replace_atomically,
        ),
        case(
            "fingerprint: is the last one stored, and undefined for an unknown or deleted document",
            &make,
            fingerprints,
        ),
        case("deleteDocument: removes every chunk of the document, and only those", &make, deletes),
        case(
            "query: returns at most topK hits, filtered first, by similarity descending, equal similarities by id",
            &make,
            ranks,
        ),
    ]
}

const STORED: [&str; 7] = ["a", "b", "c", "d", "e", "f", "g"];

/// What one paging saw: its pages, every listed document, and the ids that must be listed.
struct Paging {
    pages: Vec<DocumentPageShape>,
    items: Vec<ListedDocumentShape>,
    listed: Vec<String>,
}

async fn page_of<S: ListableVectorPortShape>(
    port: &S,
    limit: usize,
    cursor: Option<String>,
) -> Result<DocumentPageShape, BoxError> {
    let mut query = DocumentListQueryShape::new(limit);
    query.cursor = cursor;
    port.list_documents(query).await
}

async fn store_all<S: VectorPort>(port: &S) -> Result<(), String> {
    let chunks = STORED.iter().map(|id| chunk(&format!("{id}#0"), &X, &json!({})));
    store(port, chunks.collect::<Result<_, _>>()?).await
}

/// Stores seven documents, `d` twice, and pages through them with `limit`; after the first page,
/// deletes the last document listed and the first one not listed.
async fn paging<S: ListableVectorPortShape>(port: &S, limit: usize) -> Result<Paging, String> {
    store_all(port).await?;
    let d = document("d", "d-v2", vec![chunk("d#0", &X, &json!({}))?]);
    port.replace_document(d).await.map_err(text)?;
    let mut pages = vec![page_of(port, limit, None).await.map_err(text)?];
    let first: Vec<String> = pages[0].items.iter().map(|item| item.document_id.clone()).collect();
    let gone = STORED.iter().find(|id| !first.iter().any(|listed| listed == *id)).unwrap_or(&"");
    for id in [first.last().map_or("", String::as_str), gone] {
        port.delete_document(id).await.map_err(text)?;
    }
    let mut cursor = pages[0].cursor.clone();
    while let Some(after) = cursor.filter(|_| pages.len() < 20) {
        let next = page_of(port, limit, Some(after)).await.map_err(text)?;
        cursor = next.cursor.clone();
        pages.push(next);
    }
    let items = pages.iter().flat_map(|page| page.items.clone()).collect();
    let listed = STORED.iter().filter(|id| *id != gone).map(|id| (*id).to_owned()).collect();
    Ok(Paging { pages, items, listed })
}

/// At most `limit` per page, and a cursor on every page but the last, so the paging ended.
fn bounded(pages: &[DocumentPageShape], limit: usize) -> Result<(), String> {
    let shape: Vec<_> =
        pages.iter().map(|p| (p.items.len() <= limit, p.cursor.is_some())).collect();
    let want: Vec<_> = (0..pages.len()).map(|index| (true, index + 1 < pages.len())).collect();
    same(&format!("pages (within limit {limit}, cursor)"), &shape, &want)
}

async fn at_most<S: ListableVectorPortShape>(port: S) -> Result<(), String> {
    bounded(&paging(&port, 2).await?.pages, 2)
}

async fn limits<S: ListableVectorPortShape>(port: S) -> Result<(), String> {
    for limit in [1, 3] {
        let Paging { pages, items, listed } = paging(&port, limit).await?;
        bounded(&pages, limit)?;
        let ids = items.into_iter().map(|item| item.document_id).collect();
        same(&format!("listed ids at limit {limit}"), &sorted(ids), &listed)?;
    }
    Ok(())
}

/// A limit of 0 or 1,001 is refused on an empty port and on a full one; 1.5 is not a `usize`.
async fn refused<S: ListableVectorPortShape>(port: S) -> Result<(), String> {
    for cursor in [None, Some("a".to_owned())] {
        if cursor.is_some() {
            store_all(&port).await?;
        }
        for limit in [0, 1_001] {
            match page_of(&port, limit, cursor.clone()).await {
                Err(error) if config_invalid(&error) => {}
                outcome => return Err(format!("limit {limit}: gave {outcome:?}")),
            }
        }
    }
    Ok(())
}

async fn once<S: ListableVectorPortShape>(port: S) -> Result<(), String> {
    let Paging { items, .. } = paging(&port, 2).await?;
    let ids: BTreeSet<&str> = items.iter().map(|item| item.document_id.as_str()).collect();
    same("listed ids", &items.len(), &ids.len())
}

async fn every<S: ListableVectorPortShape>(port: S) -> Result<(), String> {
    let Paging { items, listed, .. } = paging(&port, 2).await?;
    let ids: BTreeSet<String> = items.into_iter().map(|item| item.document_id).collect();
    same("listed ids", &ids.into_iter().collect(), &listed)
}

async fn fingerprinted<S: ListableVectorPortShape>(port: S) -> Result<(), String> {
    let Paging { items, listed, .. } = paging(&port, 2).await?;
    let got = items.iter().map(|item| format!("{}:{}", item.document_id, item.fingerprint));
    let want = listed.iter().map(|id| format!("{id}:{id}-v{}", if id == "d" { 2 } else { 1 }));
    same("fingerprints", &sorted(got.collect()), &want.collect())
}

/// The listable vector port contract cases (ADR 0020, section 7). Each case stores seven
/// documents, `d` twice, and pages through them with `limit` 2 (1, then 3 on the same port, in
/// one case); after the first page it deletes the last document listed, which the cursor may
/// name, and one not listed yet. A page holds at most `limit` documents and every page but the
/// last has a cursor; every other document is listed exactly once, with the fingerprint it was
/// last stored with, and the one deleted before its page is not. A limit of 0 or 1,001 is refused
/// with `config_invalid`, on an empty port and on a full one (1.5 is not a `usize`). `make_port()`
/// returns a fresh, empty port of 3-dimensional vectors; each case calls it once.
pub fn listable_vector_port_contract<S, F>(make_port: F) -> Vec<ContractCase>
where
    S: ListableVectorPortShape + 'static,
    F: Fn() -> S + Send + Sync + 'static,
{
    let make = Arc::new(make_port);
    vec![
        case(
            "listDocuments: a page holds at most limit documents, and only the last page has no cursor",
            &make,
            at_most,
        ),
        case("listDocuments: no document is listed twice across the pages", &make, once),
        case(
            "listDocuments: every document present for the whole paging is listed, and one deleted before its page is not",
            &make,
            every,
        ),
        case(
            "listDocuments: each document is listed with the fingerprint it was last stored with",
            &make,
            fingerprinted,
        ),
        case(
            "listDocuments: with limits 1 and 3 too, a page holds at most limit documents, only the last page has no cursor, and every document is listed once",
            &make,
            limits,
        ),
        case(
            "listDocuments: a limit of 0, 1,001 or 1.5 rejects with a LugosError coded config_invalid before any read",
            &make,
            refused,
        ),
    ]
}
