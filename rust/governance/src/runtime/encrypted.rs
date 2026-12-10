// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Encrypting store wrappers (ADR 0017, section 7; ADR 0021, sections 5 and 6): content is sealed
//! on the way in and opened on the way out; what a store compares, filters or orders on stays
//! clear. A write re-seals only the fields it writes, with the ring's current key.
//!
//! The wrapped store's slots hold envelopes: its state and ask slots are `serde_json::Value`, its
//! string slots hold an envelope's JSON text and its JSON slots the envelope object. The wrapper's
//! own slots hold any type that serde writes and reads: the core's run state and elicitation, or
//! JSON values.

use crate::domain::keys::CipherError;
use crate::runtime::cipher::{Place, open, seal};
use crate::runtime::keys::KeyRing;
use crate::runtime::managed::ManagedConversationStoreShape;
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    ApprovalUpdate, BoxError, ConversationExchange, Created, JournalEntry, Lease, LugosError,
    RecordLease, RunEnd, RunInput, SettledOutcome, UserPart, Written, json_text,
};
use lugos_hitl::{
    AcquiredOf, ApprovalRecordOf, ApprovalWriteOf, AskSlot, Deleted, LifecycleShape,
    ListQueryShape, ManagedApprovalStoreShape, ManagedRunStoreShape, Page, PruneQueryShape,
    RunClaimOf, RunRecordOf, RunWriteOf, ScopeShape, StateSlot, StoredRunOf,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::fmt;
use std::sync::Arc;

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// The options of [`encrypted`]: the caller's key ring, read at every operation.
#[derive(Clone)]
#[non_exhaustive]
pub struct EncryptOptions {
    /// The key ring.
    pub keys: Arc<dyn KeyRing>,
}

impl EncryptOptions {
    /// Options reading `keys`.
    #[must_use]
    pub fn new(keys: Arc<dyn KeyRing>) -> Self {
        Self { keys }
    }
}

impl fmt::Debug for EncryptOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("EncryptOptions").finish_non_exhaustive()
    }
}

/// A managed store whose content is sealed in the store it wraps; see [`encrypted`].
pub struct Encrypted<T: ?Sized> {
    store: Arc<T>,
    keys: Arc<dyn KeyRing>,
}

/// A wrapper of `store`, an `Arc<dyn ManagedRunStoreShape<Value>>`, an
/// `Arc<dyn ManagedApprovalStoreShape<Value, Value>>` or an `Arc<dyn ManagedConversationStoreShape>`,
/// which seals each content slot with the ring's current key, bound to its store kind, tenant,
/// record and field, and opens it by its key id. A value that does not open fails with a
/// [`crate::CipherError`].
#[must_use]
pub fn encrypted<T: LifecycleShape + ?Sized>(
    store: Arc<T>,
    options: EncryptOptions,
) -> Encrypted<T> {
    Encrypted { store, keys: options.keys }
}

impl<T: ?Sized> Encrypted<T> {
    fn sealer<'a>(&'a self, kind: &'static str, scope: &'a ScopeShape) -> Sealer<'a> {
        Sealer { keys: &*self.keys, kind, scope }
    }
}

#[derive(Clone, Copy)]
enum Way {
    Seal,
    Open,
}

/// Seals and opens the values of one store kind under one scope.
struct Sealer<'a> {
    keys: &'a dyn KeyRing,
    kind: &'static str,
    scope: &'a ScopeShape,
}

impl Sealer<'_> {
    async fn seal<V: Serialize>(
        &self,
        id: &str,
        field: &str,
        value: &V,
    ) -> Result<Value, BoxError> {
        let place = Place { kind: self.kind, id, field };
        let text = json_text(&serde_json::to_value(value)?);
        Ok(seal(&text, self.keys, self.scope, place).await?.value())
    }

    async fn open<V: DeserializeOwned>(
        &self,
        id: &str,
        field: &str,
        sealed: &Value,
    ) -> Result<V, BoxError> {
        let place = Place { kind: self.kind, id, field };
        let text = open(sealed, self.keys, self.scope, place).await?;
        serde_json::from_str(&text).map_err(|_| {
            let at = format!("the sealed {field} of {} record {id}", self.kind);
            CipherError::DecryptFailed(format!("{at} failed to open")).into()
        })
    }

    async fn value(
        &self,
        way: Way,
        id: &str,
        field: &str,
        value: Value,
    ) -> Result<Value, BoxError> {
        match way {
            Way::Seal => self.seal(id, field, &value).await,
            Way::Open => self.open(id, field, &value).await,
        }
    }

    async fn text(
        &self,
        way: Way,
        id: &str,
        field: &str,
        text: String,
    ) -> Result<String, BoxError> {
        match way {
            Way::Seal => self.sealed_text(id, field, &text).await,
            Way::Open => self.open(id, field, &Value::String(text)).await,
        }
    }

    /// `value` sealed as the JSON text of its envelope: a text, or parts.
    async fn sealed_text<V: Serialize>(
        &self,
        id: &str,
        field: &str,
        value: &V,
    ) -> Result<String, BoxError> {
        let place = Place { kind: self.kind, id, field };
        let plaintext = json_text(&serde_json::to_value(value)?);
        Ok(seal(&plaintext, self.keys, self.scope, place).await?.text())
    }

    /// A conversation input, sealed as the JSON text of its envelope, or opened from it.
    async fn input(
        &self,
        way: Way,
        id: &str,
        field: &str,
        input: RunInput,
    ) -> Result<RunInput, BoxError> {
        match way {
            Way::Seal => Ok(RunInput::Text(self.sealed_text(id, field, &input).await?)),
            Way::Open => self.open(id, field, &serde_json::to_value(input)?).await,
        }
    }

    /// Tool content's parts, sealed as one text part holding the JSON text of their envelope, or
    /// opened from it.
    async fn parts(
        &self,
        way: Way,
        id: &str,
        field: &str,
        parts: Vec<UserPart>,
    ) -> Result<Vec<UserPart>, BoxError> {
        match (way, parts.first()) {
            (Way::Seal, _) => {
                Ok(vec![UserPart::Text { text: self.sealed_text(id, field, &parts).await? }])
            }
            (Way::Open, Some(UserPart::Text { text })) => {
                self.open(id, field, &Value::String(text.clone())).await
            }
            (Way::Open, _) => self.open(id, field, &serde_json::to_value(parts)?).await,
        }
    }

    async fn some_value(
        &self,
        way: Way,
        id: &str,
        field: &str,
        value: Option<Value>,
    ) -> Result<Option<Value>, BoxError> {
        Ok(match value {
            Some(value) => Some(self.value(way, id, field, value).await?),
            None => None,
        })
    }

    async fn some_text(
        &self,
        way: Way,
        id: &str,
        field: &str,
        text: Option<String>,
    ) -> Result<Option<String>, BoxError> {
        Ok(match text {
            Some(text) => Some(self.text(way, id, field, text).await?),
            None => None,
        })
    }

    /// A journal entry's outcome, sealed or opened on its one content slot.
    async fn entry(
        &self,
        way: Way,
        run_id: &str,
        mut entry: JournalEntry,
    ) -> Result<JournalEntry, BoxError> {
        let field = format!("journal:{}", entry.key);
        entry.outcome = match entry.outcome {
            Some(SettledOutcome::Returned { value, usage }) => {
                let value = self.value(way, run_id, &field, value).await?;
                Some(SettledOutcome::Returned { value, usage })
            }
            Some(SettledOutcome::Coded { code, message, usage }) => {
                let message = self.text(way, run_id, &field, message).await?;
                Some(SettledOutcome::Coded { code, message, usage })
            }
            Some(SettledOutcome::Threw { mut error, usage }) => {
                error.message = self.text(way, run_id, &field, error.message).await?;
                Some(SettledOutcome::Threw { error, usage })
            }
            // Tool content: its value on the entry's slot, its parts on `content:<key>`.
            Some(SettledOutcome::Attached { value, content, usage }) => {
                let value = self.value(way, run_id, &field, value).await?;
                let at = format!("content:{}", entry.key);
                let content = self.parts(way, run_id, &at, content).await?;
                Some(SettledOutcome::Attached { value, content, usage })
            }
            None => None,
            // An outcome this version does not know is refused, never stored in clear.
            Some(_) => return Err(LugosError::config("encrypted seals no such outcome").into()),
        };
        Ok(entry)
    }

    async fn journal(
        &self,
        way: Way,
        run_id: &str,
        journal: Vec<JournalEntry>,
    ) -> Result<Vec<JournalEntry>, BoxError> {
        let mut entries = Vec::with_capacity(journal.len());
        for entry in journal {
            entries.push(self.entry(way, run_id, entry).await?);
        }
        Ok(entries)
    }

    /// A run's end, sealed or opened: its output or its error message.
    async fn end(
        &self,
        way: Way,
        run_id: &str,
        end: Option<RunEnd>,
    ) -> Result<Option<RunEnd>, BoxError> {
        Ok(match end {
            Some(RunEnd::Failed { mut error }) => {
                error.message = self.text(way, run_id, "end", error.message).await?;
                Some(RunEnd::Failed { error })
            }
            Some(RunEnd::Stopped { stop_reason, output }) => {
                let output = self.some_value(way, run_id, "end", output).await?;
                Some(RunEnd::Stopped { stop_reason, output })
            }
            None => None,
        })
    }

    async fn sealed_run<S: Serialize>(
        &self,
        record: RunRecordOf<S>,
    ) -> Result<RunRecordOf<Value>, BoxError> {
        let RunRecordOf { run_id, state, status, end, version, lease, journal } = record;
        let state = self.seal(&run_id, "state", &state).await?;
        let journal = self.journal(Way::Seal, &run_id, journal).await?;
        let end = self.end(Way::Seal, &run_id, end).await?;
        Ok(RunRecordOf { run_id, state, status, end, version, lease, journal })
    }

    async fn opened_run<S: DeserializeOwned>(
        &self,
        record: RunRecordOf<Value>,
    ) -> Result<RunRecordOf<S>, BoxError> {
        let RunRecordOf { run_id, state, status, end, version, lease, journal } = record;
        let state = self.open(&run_id, "state", &state).await?;
        let journal = self.journal(Way::Open, &run_id, journal).await?;
        let end = self.end(Way::Open, &run_id, end).await?;
        Ok(RunRecordOf { run_id, state, status, end, version, lease, journal })
    }

    async fn opened_stored<S: DeserializeOwned>(
        &self,
        run_id: &str,
        stored: StoredRunOf<Value>,
    ) -> Result<StoredRunOf<S>, BoxError> {
        let StoredRunOf { state, version, claimed } = stored;
        Ok(StoredRunOf { state: self.open(run_id, "state", &state).await?, version, claimed })
    }

    /// The answer fields of an approval, sealed or opened.
    async fn answer(
        &self,
        way: Way,
        id: &str,
        mut update: ApprovalUpdate,
    ) -> Result<ApprovalUpdate, BoxError> {
        update.reason = self.some_text(way, id, "reason", update.reason).await?;
        update.edited_input = self.some_value(way, id, "editedInput", update.edited_input).await?;
        update.content = self.some_value(way, id, "content", update.content).await?;
        Ok(update)
    }

    async fn sealed_request<A: Serialize>(
        &self,
        request: ApprovalRecordOf<A>,
    ) -> Result<ApprovalRecordOf<Value>, BoxError> {
        let ApprovalRecordOf { record, elicitation } = request;
        let id = record.request_id.clone();
        let record = self.request_fields(Way::Seal, &id, record).await?;
        let elicitation = match elicitation {
            Some(ask) => Some(self.seal(&id, "elicitation", &ask).await?),
            None => None,
        };
        Ok(ApprovalRecordOf { record, elicitation })
    }

    async fn opened_request<A: DeserializeOwned>(
        &self,
        request: ApprovalRecordOf<Value>,
    ) -> Result<ApprovalRecordOf<A>, BoxError> {
        let ApprovalRecordOf { record, elicitation } = request;
        let id = record.request_id.clone();
        let record = self.request_fields(Way::Open, &id, record).await?;
        let elicitation = match elicitation {
            Some(ask) => Some(self.open(&id, "elicitation", &ask).await?),
            None => None,
        };
        Ok(ApprovalRecordOf { record, elicitation })
    }

    async fn request_fields(
        &self,
        way: Way,
        id: &str,
        mut record: lugos_core::ApprovalRecord,
    ) -> Result<lugos_core::ApprovalRecord, BoxError> {
        record.input = self.some_value(way, id, "input", record.input).await?;
        record.edited_input = self.some_value(way, id, "editedInput", record.edited_input).await?;
        record.content = self.some_value(way, id, "content", record.content).await?;
        record.reason = self.some_text(way, id, "reason", record.reason).await?;
        record.request_reason =
            self.some_text(way, id, "requestReason", record.request_reason).await?;
        Ok(record)
    }

    async fn opened_write<A: DeserializeOwned>(
        &self,
        write: ApprovalWriteOf<Value>,
    ) -> Result<ApprovalWriteOf<A>, BoxError> {
        Ok(match write {
            ApprovalWriteOf::Ok(record) => ApprovalWriteOf::Ok(self.opened_request(record).await?),
            ApprovalWriteOf::Conflict(record) => {
                ApprovalWriteOf::Conflict(self.opened_request(record).await?)
            }
        })
    }

    async fn opened_requests<A: DeserializeOwned>(
        &self,
        found: Vec<ApprovalRecordOf<Value>>,
    ) -> Result<Vec<ApprovalRecordOf<A>>, BoxError> {
        let mut records = Vec::with_capacity(found.len());
        for record in found {
            records.push(self.opened_request(record).await?);
        }
        Ok(records)
    }
}

impl<T: LifecycleShape + ?Sized> LifecycleShape for Encrypted<T> {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        self.store.delete(id, scope)
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        self.store.prune(query, scope)
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        self.store.list(query, scope)
    }
}

impl<S> ManagedRunStoreShape<S> for Encrypted<dyn ManagedRunStoreShape<Value>>
where
    S: StateSlot + Serialize + DeserializeOwned,
{
    fn create<'a>(&'a self, record: S::Record, scope: &'a ScopeShape) -> Out<'a, Created> {
        async move {
            let sealed = self.sealer("run", scope).sealed_run(record.into()).await?;
            self.store.create(sealed, scope).await
        }
        .boxed()
    }

    fn load<'a>(&'a self, run_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Option<S::Record>> {
        async move {
            let Some(record) = self.store.load(run_id, scope).await? else { return Ok(None) };
            Ok(Some(self.sealer("run", scope).opened_run(record).await?.into()))
        }
        .boxed()
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, S::Acquired> {
        async move {
            let sealer = self.sealer("run", scope);
            let acquired = match self.store.acquire(run_id, version, lease, now, scope).await? {
                AcquiredOf::Ok(record) => AcquiredOf::Ok(sealer.opened_run(record).await?),
                AcquiredOf::Conflict(record) => {
                    AcquiredOf::Conflict(sealer.opened_run(record).await?)
                }
                AcquiredOf::Missing => AcquiredOf::Missing,
            };
            Ok(acquired.into())
        }
        .boxed()
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: S::Write,
        scope: &'a ScopeShape,
    ) -> Out<'a, Written> {
        async move {
            let sealer = self.sealer("run", scope);
            let update: RunWriteOf<S> = update.into();
            let mut write = RunWriteOf::<Value>::default();
            write.state = match update.state {
                Some(state) => Some(sealer.seal(run_id, "state", &state).await?),
                None => None,
            };
            write.entry = match update.entry {
                Some(entry) => Some(sealer.entry(Way::Seal, run_id, entry).await?),
                None => None,
            };
            write.end = sealer.end(Way::Seal, run_id, update.end).await?;
            write.status = update.status;
            write.expires_at = update.expires_at;
            self.store.write(run_id, lease, write, scope).await
        }
        .boxed()
    }
}

impl<S, A> ManagedApprovalStoreShape<S, A>
    for Encrypted<dyn ManagedApprovalStoreShape<Value, Value>>
where
    S: StateSlot + Serialize + DeserializeOwned,
    A: AskSlot + Serialize + DeserializeOwned,
{
    fn save_run<'a>(&'a self, run_id: &'a str, state: S, scope: &'a ScopeShape) -> Out<'a, ()> {
        async move {
            let sealed = self.sealer("approval", scope).seal(run_id, "state", &state).await?;
            self.store.save_run(run_id, sealed, scope).await
        }
        .boxed()
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<S::Stored>> {
        async move {
            let Some(stored) = self.store.load_run(run_id, scope).await? else { return Ok(None) };
            let opened = self.sealer("approval", scope).opened_stored(run_id, stored).await?;
            Ok(Some(opened.into()))
        }
        .boxed()
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, S::Claim> {
        async move {
            let sealer = self.sealer("approval", scope);
            let claim = match self.store.claim_run(run_id, version, scope).await? {
                RunClaimOf::Ok(run) => RunClaimOf::Ok(sealer.opened_stored(run_id, run).await?),
                RunClaimOf::Conflict(run) => {
                    RunClaimOf::Conflict(sealer.opened_stored(run_id, run).await?)
                }
                RunClaimOf::Missing => RunClaimOf::Missing,
            };
            Ok(claim.into())
        }
        .boxed()
    }

    fn put<'a>(&'a self, record: A::Record, scope: &'a ScopeShape) -> Out<'a, A::Write> {
        async move {
            let sealer = self.sealer("approval", scope);
            let sealed = sealer.sealed_request(record.into()).await?;
            let written = self.store.put(sealed, scope).await?;
            Ok(sealer.opened_write(written).await?.into())
        }
        .boxed()
    }

    fn get<'a>(&'a self, request_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Option<A::Record>> {
        async move {
            let Some(record) = self.store.get(request_id, scope).await? else { return Ok(None) };
            Ok(Some(self.sealer("approval", scope).opened_request(record).await?.into()))
        }
        .boxed()
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<A::Write>> {
        async move {
            let sealer = self.sealer("approval", scope);
            let update = sealer.answer(Way::Seal, request_id, update).await?;
            let Some(written) = self.store.answer(request_id, version, update, scope).await? else {
                return Ok(None);
            };
            Ok(Some(sealer.opened_write(written).await?.into()))
        }
        .boxed()
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<A::Record>> {
        async move {
            let found = self.store.pending_for(assignee, scope).await?;
            let opened = self.sealer("approval", scope).opened_requests(found).await?;
            Ok(opened.into_iter().map(Into::into).collect())
        }
        .boxed()
    }

    fn for_run<'a>(&'a self, run_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Vec<A::Record>> {
        async move {
            let found = self.store.for_run(run_id, scope).await?;
            let opened = self.sealer("approval", scope).opened_requests(found).await?;
            Ok(opened.into_iter().map(Into::into).collect())
        }
        .boxed()
    }
}

impl ManagedConversationStoreShape for Encrypted<dyn ManagedConversationStoreShape> {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ConversationExchange>> {
        async move {
            let sealer = self.sealer("conversation", scope);
            let mut exchanges = Vec::new();
            for exchange in self.store.load(conversation_id, last, scope).await? {
                let ConversationExchange { run_id, input, output } = exchange;
                let field = format!("input:{run_id}");
                let input = sealer.input(Way::Open, conversation_id, &field, input).await?;
                let field = format!("output:{run_id}");
                let output = sealer.value(Way::Open, conversation_id, &field, output).await?;
                exchanges.push(ConversationExchange { run_id, input, output });
            }
            Ok(exchanges)
        }
        .boxed()
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> Out<'a, ()> {
        async move {
            let sealer = self.sealer("conversation", scope);
            let ConversationExchange { run_id, input, output } = exchange;
            let field = format!("input:{run_id}");
            let input = sealer.input(Way::Seal, conversation_id, &field, input).await?;
            let field = format!("output:{run_id}");
            let output = sealer.value(Way::Seal, conversation_id, &field, output).await?;
            let sealed = ConversationExchange { run_id, input, output };
            self.store.append(conversation_id, sealed, scope).await
        }
        .boxed()
    }
}
