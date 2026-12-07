// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What a cached model may store and replay (ADR 0015, section 7). A part's provider data is a
//! `serde_json::Value`, so it is JSON by its type.

use lugos_core::{ModelStreamPart, UnifiedFinishReason};

/// Whether `parts` is a complete reply worth replaying: its only `finish` or `error` part is its
/// last, a `finish` with unified `stop` or `tool-calls`.
pub(crate) fn is_complete_reply(parts: &[ModelStreamPart]) -> bool {
    let ends = |part: &&ModelStreamPart| {
        matches!(part, ModelStreamPart::Finish { .. } | ModelStreamPart::Error { .. })
    };
    parts.iter().filter(ends).count() == 1
        && matches!(
            parts.last(),
            Some(ModelStreamPart::Finish { finish_reason, .. })
                if matches!(finish_reason.unified, UnifiedFinishReason::Stop | UnifiedFinishReason::ToolCalls)
        )
}
