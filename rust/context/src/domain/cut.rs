// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Where compaction cuts the planned messages (ADR 0016, section 7). A unit is an assistant
//! message with the messages that follow it up to the next one, so a tool call and its results
//! always fall on the same side of the cut.

use lugos_core::{AssistantPart, Message};

/// The planned messages split for a summary: the head is summarised, the tail kept.
pub(crate) struct Cut {
    pub(crate) system: Vec<Message>,
    pub(crate) head: Vec<Message>,
    pub(crate) tail: Vec<Message>,
}

/// The head holds the first `floor((S − keep_steps) / chunk_steps) × chunk_steps` of the `S`
/// units and every non-system message before them; the tail, the rest without provider data.
/// `None` when the head holds no unit.
pub(crate) fn cut(messages: &[Message], keep_steps: u64, chunk_steps: u64) -> Option<Cut> {
    let starts: Vec<usize> = (0..messages.len())
        .filter(|&at| matches!(messages[at], Message::Assistant { .. }))
        .collect();
    let units = (starts.len() as u64).checked_sub(keep_steps)? / chunk_steps * chunk_steps;
    let end = *starts.get(usize::try_from(units).ok()?).filter(|_| units > 0)?;
    let (before, after) = messages.split_at(end);
    let system = |message: &&Message| matches!(message, Message::System { .. });
    Some(Cut {
        system: before.iter().filter(system).cloned().collect(),
        head: before.iter().filter(|message| !system(message)).cloned().collect(),
        tail: after.iter().map(without_provider_data).collect(),
    })
}

/// An assistant message without its provider data; any other message unchanged.
fn without_provider_data(message: &Message) -> Message {
    match message {
        Message::Assistant { content } => Message::Assistant {
            content: content
                .iter()
                .filter(|part| !matches!(part, AssistantPart::ProviderData(_)))
                .cloned()
                .collect(),
        },
        other => other.clone(),
    }
}
