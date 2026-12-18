/**
 * The words and shapes of an office's review levels on an internal request.
 *
 * Client-safe on purpose: the request panels and the hierarchy editor are
 * `'use client'` components, so they read their labels from here rather than
 * from `office-review.ts`, which reaches the database.
 */

/** How a review level's record ended. */
export const REVIEW_STATUS = {
  /** The rank holder reviewed it, recommended, and e-signed. */
  Signed: 'signed',
  /** Still unsigned when the Head of Department decided without waiting. */
  Bypassed: 'bypassed',
} as const;

export type ReviewStatus = (typeof REVIEW_STATUS)[keyof typeof REVIEW_STATUS];

/** What a reviewer advises the Head to do. Advice only: the Head decides. */
export const RECOMMENDATION = {
  Approve: 'approve',
  Return: 'return',
  Deny: 'deny',
} as const;

export type Recommendation = (typeof RECOMMENDATION)[keyof typeof RECOMMENDATION];

export const RECOMMENDATIONS: Recommendation[] = [
  RECOMMENDATION.Approve,
  RECOMMENDATION.Return,
  RECOMMENDATION.Deny,
];

export function isRecommendation(value: unknown): value is Recommendation {
  return typeof value === 'string' && (RECOMMENDATIONS as string[]).includes(value);
}

/** The choice as the reviewer picks it. */
export const RECOMMENDATION_CHOICE: Record<Recommendation, string> = {
  approve: 'Recommend approval',
  return: 'Recommend return for revision',
  deny: 'Recommend denial',
};

/** The record as everyone else reads it. */
export const RECOMMENDATION_LABEL: Record<Recommendation, string> = {
  approve: 'Recommends approval',
  return: 'Recommends return for revision',
  deny: 'Recommends denial',
};

/**
 * Where one level stands on one hop:
 *  - `signed` / `bypassed`: recorded, see `REVIEW_STATUS`;
 *  - `waiting`: someone holds the rank and has not signed yet;
 *  - `vacant`: nobody holds the rank, so the level is passed over rather than
 *    leaving the request stuck at an office.
 */
export type ReviewLevelState = 'signed' | 'bypassed' | 'waiting' | 'vacant';

/** One level, as the request page draws it. */
export type ReviewLevelView = {
  key: string;
  title: string;
  /** 1 reviews first. */
  level: number;
  state: ReviewLevelState;
  /** The level whose turn it is now (the first one waiting). */
  isCurrent: boolean;
  /** Who holds the rank, for a level still waiting. */
  holders: string[];
  /** Who signed it, or for a bypassed level the Head who decided. */
  reviewer: string | null;
  recommendation: Recommendation | null;
  remarks: string | null;
  actedAt: string | null;
  signatureUrl: string | null;
};

/** "1st", "2nd", "3rd", "4th"… for "Reviews 2nd". */
export function ordinal(value: number): string {
  const tens = value % 100;

  if (tens >= 11 && tens <= 13) {
    return `${value}th`;
  }

  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

/** The person at the top of every office's ladder. */
export const HEAD_TITLE = 'Head of Department';

/** A rank's title, as typed on the hierarchy page. */
export const RANK_TITLE_LIMIT = 100;

/** Enough for any office's ladder; a guard against a runaway form. */
export const MAX_RANKS = 10;
