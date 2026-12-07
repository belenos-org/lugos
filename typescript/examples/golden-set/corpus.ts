// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A synthetic corpus written for lugos: the help pages of the Orvane Library Cooperative, an
// invented library network. Drafts hold answers that are not public yet: the retriever's
// mandatory filter { status: 'published' } must keep them out of every answer.
import type { SourceDocument } from '@lugos/rag'

/** An article of the corpus: Markdown text, a title and a publication status. */
export type Article = SourceDocument & {
  readonly metadata: { readonly status: 'published' | 'draft'; readonly title: string }
}

const published = (documentId: string, title: string, body: string): Article => ({
  documentId,
  text: `# ${title}\n\n${body}`,
  metadata: { status: 'published', title },
})

const draft = (documentId: string, title: string, body: string): Article => ({
  documentId,
  text: `# ${title}\n\n${body}`,
  metadata: { status: 'draft', title },
})

export const articles: readonly Article[] = [
  published(
    'branches',
    'Our branches',
    'The Orvane Library Cooperative runs five branches: Harbour, Millbrook, Old Quarter, Saltmarsh and Hilltop. Every branch lends books, music and films, and members may return items to any branch.',
  ),
  published(
    'opening-hours',
    'Opening hours',
    '## Harbour\n\nHarbour opens from 8:00 to 21:00 on weekdays and from 10:00 to 18:00 on Saturdays. It is closed on Sundays.\n\n## Millbrook\n\nMillbrook opens from 9:00 to 17:00, Tuesday to Saturday. It is closed on Sundays and Mondays.',
  ),
  published(
    'membership-card',
    'Membership card',
    'The membership card is free for every resident of Orvane. Bring a proof of address to any branch desk. A replacement card for a lost or damaged card costs 3 crowns.',
  ),
  published(
    'loans',
    'Loans and renewals',
    'A loan lasts 21 days. A member may borrow up to 12 items at once. Each loan can be renewed twice, online or at a desk, unless another member has reserved the item.',
  ),
  published(
    'late-returns',
    'Late returns',
    'The cooperative abolished late fines in 2019: overdue items cost nothing. An item overdue for more than 30 days blocks new loans until it comes back.',
  ),
  published(
    'tool-library',
    'Tool library',
    'The Millbrook tool library lends drills, ladders, sewing machines and garden tools for 7 days. Borrowing a tool requires a deposit of 10 crowns, returned with the tool.',
  ),
  published(
    'seed-library',
    'Seed library',
    'The Saltmarsh seed library gives vegetable and flower seeds to members. A seed swap takes place every March, and gardeners return part of their harvested seeds in autumn.',
  ),
  published(
    'home-delivery',
    'Home delivery',
    'Volunteers deliver books by bicycle on Tuesdays and Fridays to members over 70 and to members with reduced mobility. Ask for home delivery at any branch desk.',
  ),
  published(
    'reading-circles',
    'Reading circles',
    'Reading circles meet once a month in every branch. The Old Quarter poetry circle meets on the first Thursday of the month at 18:30. Newcomers are welcome without booking.',
  ),
  published(
    'makerspace',
    'Hilltop makerspace',
    'The Hilltop makerspace offers 3D printers, a laser cutter and electronics benches. A safety induction is required before using the laser cutter. Members book slots of 2 hours.',
  ),
  published(
    'archive',
    'City archive',
    'The city archive in the Old Quarter keeps maps drawn from 1702, photographs and parish registers. Its reading room opens by appointment only: book a visit at least two days ahead.',
  ),
  published(
    'governance',
    'How the cooperative is run',
    "Members own the cooperative. The members' assembly meets every April and elects a council of nine members. Each member has one vote, whatever their seniority.",
  ),
  published(
    'volunteers',
    'Volunteering',
    'Volunteers shelve books, help at events and deliver books. Volunteers must be at least 16 years old and follow one training session before their first shift.',
  ),
  published(
    'accessibility',
    'Accessibility',
    'All five branches have step-free entrances. Hearing loops are installed at the Harbour and Hilltop desks. Every branch keeps a large print collection.',
  ),
  published(
    'digital-lending',
    'Digital lending',
    'Members borrow e-books and audiobooks through the reading app of the cooperative. Each member may borrow 5 digital titles per month; a title returns itself after 14 days.',
  ),
  draft(
    'night-library',
    'Night library (draft)',
    'From autumn 2027, Harbour would become a night library open until 2:00 on Fridays, staffed by volunteers. Not decided yet.',
  ),
  draft(
    'non-resident-fee',
    'Fee for non-residents (draft)',
    'The council proposes an annual fee of 15 crowns for members who do not live in Orvane. The assembly has not voted on it.',
  ),
  draft(
    'eastgate-branch',
    'A sixth branch at Eastgate (draft)',
    'A sixth branch could open in the old Eastgate railway depot in 2028, with a children floor and a café.',
  ),
  draft(
    'canal-delivery',
    'Canal boat delivery (draft)',
    'A trial would deliver books by cargo boat along the canal to the Saltmarsh houseboats every second Wednesday.',
  ),
  draft(
    'chess-tournament',
    'Chess tournament (draft)',
    'The Old Quarter branch plans a winter chess tournament; the winner would receive a year of free makerspace slots.',
  ),
]
