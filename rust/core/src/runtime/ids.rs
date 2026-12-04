// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The default id generator, one of the two ambient files of lugos-core (ADR 0018, section 7).

use crate::ports::ids::IdGen;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};

/// The default id generator of an agent with no `ids`: version-4 UUID strings from 128 bits
/// hashed with a `RandomState` (seeded by the operating system) over a counter. Ids are not
/// secrets.
#[derive(Debug, Default)]
pub struct RandomIds {
    state: RandomState,
    drawn: AtomicU64,
}

impl IdGen for RandomIds {
    fn next_id(&self) -> String {
        let count = self.drawn.fetch_add(1, Ordering::Relaxed);
        let half = |side: u64| {
            let mut hasher = self.state.build_hasher();
            hasher.write_u64(count);
            hasher.write_u64(side);
            hasher.finish()
        };
        let high = (half(0) & !0xf000) | 0x4000;
        let low = (half(1) & !(0xc << 60)) | (0x8 << 60);
        format!(
            "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
            high >> 32,
            (high >> 16) & 0xffff,
            high & 0xffff,
            low >> 48,
            low & 0xffff_ffff_ffff
        )
    }
}
