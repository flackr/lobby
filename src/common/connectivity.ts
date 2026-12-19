/**
 * Shared peer connectivity scoring utilities used by both:
 * 1. P2P media track relay selection (VoiceChat / VideoChat)
 * 2. Connectivity-aware broadcaster election with anti-flap hysteresis
 */

export interface PeerConnectivityGraph {
  /** All active peer clientIds in the room (including the local peer). */
  peerIds: readonly string[];
  /**
   * Returns the measured 2-way P2P RTT in milliseconds between two distinct
   * peers, or `null` if unknown/unmeasured.
   */
  getPairPing: (a: string, b: string) => number | null;
  /**
   * Optional predicate indicating whether `a` and `b` are known to have a
   * working direct (non-relayed) link. Returning `false` excludes `(a, b)` as
   * a direct edge; returning `true` or omitting this callback falls back to
   * measured RTT availability.
   */
  hasDirectLink?: (a: string, b: string) => boolean;
  /**
   * Optional predicate indicating whether `clientId` is currently in a
   * background/hidden tab. Backgrounded peers incur a scoring penalty rather
   * than being strictly excluded, so foreground peers are preferred when
   * connectivity is comparable while healthy background desktop peers can
   * still serve as broadcaster.
   */
  isHidden?: (clientId: string) => boolean;
}

export interface RelayCandidateScore {
  clientId: string;
  /** Combined 2-hop RTT `rtt(source, relay) + rtt(relay, target)` or `Infinity` if unmeasured. */
  totalRttMs: number;
  /** True when this candidate is the current room broadcaster. */
  isBroadcaster: boolean;
}

export interface RelaySelectionOptions {
  /** Current broadcaster clientId (preferred tie-breaker within `broadcasterBonusMs`). */
  broadcasterClientId?: string | null;
  /** Prefer the current broadcaster when its 2-hop RTT is within this margin (default 25ms). */
  broadcasterBonusMs?: number;
  /** Optional filter restricting eligible relays (e.g. peers currently in voice / holding origin's stream). */
  isEligibleRelay?: (candidateId: string) => boolean;
  /** Candidate IDs to skip (e.g. relays that already failed or rejected). */
  excludeIds?: ReadonlySet<string>;
}

export interface BroadcasterCandidateScore {
  clientId: string;
  /** Number of other peers in the room directly reachable from this candidate. */
  reachableCount: number;
  /** Total number of other peers in the room (`peerIds.length - 1`). */
  totalOtherPeers: number;
  /** Mean 2-way RTT (ms) across reachable peers with known RTT, or `Infinity` if none measured. */
  avgRttMs: number;
  /** Worst (max) 2-way RTT (ms) across reachable peers with known RTT, or `Infinity` if none measured. */
  maxRttMs: number;
  /** Number of peers with a measured RTT sample from this candidate. */
  measuredCount: number;
  /** True when this candidate's tab/document is currently hidden/backgrounded. */
  isHidden: boolean;
  /** True when this candidate is the current broadcaster. */
  isCurrentBroadcaster: boolean;
}

export interface BroadcasterElectionOptions {
  /**
   * Minimum relative avg RTT improvement required to replace the current
   * broadcaster when reachability is equal (default 0.30 = 30%).
   */
  minRelativeRttImprovement?: number;
  /**
   * Minimum absolute avg RTT improvement (ms) required to replace the current
   * broadcaster when reachability is equal (default 30ms).
   */
  minAbsoluteRttImprovementMs?: number;
  /**
   * Effective RTT penalty (ms) applied to hidden/backgrounded tabs when
   * ranking broadcaster candidates (default 150ms).
   */
  hiddenPenaltyMs?: number;
  /**
   * Optional predicate restricting which peers are eligible to be elected as
   * broadcaster (e.g. peers currently connected to the signaling server).
   */
  isEligibleCandidate?: (clientId: string) => boolean;
}

export interface BroadcasterEvaluationResult {
  scores: BroadcasterCandidateScore[];
  /** Highest-scoring eligible candidate overall (even if below hysteresis threshold). */
  bestCandidateId: string | null;
  /**
   * Non-null ONLY when a candidate beats the current broadcaster past the
   * hysteresis threshold (or there is no current broadcaster).
   */
  recommendedBroadcasterId: string | null;
  reason?: 'no-broadcaster' | 'better-reachability' | 'better-rtt';
}

export const DEFAULT_RELAY_BROADCASTER_BONUS_MS = 25;
export const DEFAULT_BROADCASTER_MIN_RELATIVE_RTT_IMPROVEMENT = 0.3;
export const DEFAULT_BROADCASTER_MIN_ABSOLUTE_RTT_IMPROVEMENT_MS = 30;
export const DEFAULT_BROADCASTER_HIDDEN_PENALTY_MS = 150;

function validRtt(rtt: number | null | undefined): number | null {
  return typeof rtt === 'number' && Number.isFinite(rtt) && rtt >= 0
    ? rtt
    : null;
}

/**
 * Ranks candidate relay peers `C` capable of forwarding media between
 * `sourceId` and `targetId`, ordered from best to worst.
 */
export function rankRelayPeers(
  sourceId: string,
  targetId: string,
  graph: PeerConnectivityGraph,
  options: RelaySelectionOptions = {}
): RelayCandidateScore[] {
  const broadcasterId = options.broadcasterClientId ?? null;
  const broadcasterBonusMs =
    options.broadcasterBonusMs ?? DEFAULT_RELAY_BROADCASTER_BONUS_MS;
  const excludeIds = options.excludeIds;
  const seen = new Set<string>();
  const scores: RelayCandidateScore[] = [];

  for (const candidateId of graph.peerIds) {
    if (
      !candidateId ||
      candidateId === sourceId ||
      candidateId === targetId ||
      seen.has(candidateId)
    ) {
      continue;
    }
    seen.add(candidateId);
    if (excludeIds?.has(candidateId)) {
      continue;
    }
    if (options.isEligibleRelay && !options.isEligibleRelay(candidateId)) {
      continue;
    }
    if (graph.hasDirectLink) {
      if (
        !graph.hasDirectLink(sourceId, candidateId) ||
        !graph.hasDirectLink(candidateId, targetId)
      ) {
        continue;
      }
    }

    const rttSource = validRtt(graph.getPairPing(sourceId, candidateId));
    const rttTarget = validRtt(graph.getPairPing(candidateId, targetId));
    const totalRttMs =
      rttSource !== null && rttTarget !== null
        ? rttSource + rttTarget
        : Infinity;

    scores.push({
      clientId: candidateId,
      totalRttMs,
      isBroadcaster: broadcasterId !== null && candidateId === broadcasterId,
    });
  }

  scores.sort((a, b) => {
    const aFinite = Number.isFinite(a.totalRttMs);
    const bFinite = Number.isFinite(b.totalRttMs);
    if (aFinite !== bFinite) {
      return aFinite ? -1 : 1;
    }
    if (aFinite && bFinite) {
      const effA = a.totalRttMs - (a.isBroadcaster ? broadcasterBonusMs : 0);
      const effB = b.totalRttMs - (b.isBroadcaster ? broadcasterBonusMs : 0);
      if (effA !== effB) {
        return effA - effB;
      }
      if (a.totalRttMs !== b.totalRttMs) {
        return a.totalRttMs - b.totalRttMs;
      }
    } else if (a.isBroadcaster !== b.isBroadcaster) {
      return a.isBroadcaster ? -1 : 1;
    }
    return a.clientId.localeCompare(b.clientId);
  });

  return scores;
}

/**
 * Selects the single best relay peer `C` to bridge media between `sourceId` and
 * `targetId`, or `null` if no eligible relay exists.
 */
export function selectBestRelayPeer(
  sourceId: string,
  targetId: string,
  graph: PeerConnectivityGraph,
  options: RelaySelectionOptions = {}
): string | null {
  const ranked = rankRelayPeers(sourceId, targetId, graph, options);
  return ranked.length > 0 ? ranked[0].clientId : null;
}

/**
 * Scores all peers in the room as broadcaster candidates based on direct
 * reachability and pairwise RTT, and applies anti-flap hysteresis against the
 * current broadcaster.
 */
export function evaluateBroadcasterElection(
  graph: PeerConnectivityGraph,
  currentBroadcasterId: string | null,
  options: BroadcasterElectionOptions = {}
): BroadcasterEvaluationResult {
  const minRelative =
    options.minRelativeRttImprovement ??
    DEFAULT_BROADCASTER_MIN_RELATIVE_RTT_IMPROVEMENT;
  const minAbsolute =
    options.minAbsoluteRttImprovementMs ??
    DEFAULT_BROADCASTER_MIN_ABSOLUTE_RTT_IMPROVEMENT_MS;
  const hiddenPenaltyMs =
    options.hiddenPenaltyMs ?? DEFAULT_BROADCASTER_HIDDEN_PENALTY_MS;
  const effectiveRtt = (score: BroadcasterCandidateScore): number =>
    Number.isFinite(score.avgRttMs)
      ? score.avgRttMs + (score.isHidden ? hiddenPenaltyMs : 0)
      : Infinity;

  const uniquePeers = Array.from(new Set(graph.peerIds)).filter(Boolean);
  const totalOtherPeers = Math.max(0, uniquePeers.length - 1);
  const scores: BroadcasterCandidateScore[] = [];

  for (const candidateId of uniquePeers) {
    let reachableCount = 0;
    let measuredCount = 0;
    let sumRtt = 0;
    let maxRtt = 0;

    for (const otherId of uniquePeers) {
      if (otherId === candidateId) continue;
      const rtt = validRtt(graph.getPairPing(candidateId, otherId));
      const direct = graph.hasDirectLink
        ? graph.hasDirectLink(candidateId, otherId)
        : rtt !== null;
      if (direct) {
        reachableCount += 1;
        if (rtt !== null) {
          measuredCount += 1;
          sumRtt += rtt;
          if (rtt > maxRtt) {
            maxRtt = rtt;
          }
        }
      }
    }

    const avgRttMs = measuredCount > 0 ? sumRtt / measuredCount : Infinity;
    const maxRttMs = measuredCount > 0 ? maxRtt : Infinity;
    const isHidden = Boolean(graph.isHidden?.(candidateId));

    scores.push({
      clientId: candidateId,
      reachableCount,
      totalOtherPeers,
      avgRttMs,
      maxRttMs,
      measuredCount,
      isHidden,
      isCurrentBroadcaster:
        currentBroadcasterId !== null && candidateId === currentBroadcasterId,
    });
  }

  scores.sort((a, b) => {
    if (a.reachableCount !== b.reachableCount) {
      return b.reachableCount - a.reachableCount;
    }
    const aFinite = Number.isFinite(a.avgRttMs);
    const bFinite = Number.isFinite(b.avgRttMs);
    if (aFinite !== bFinite) {
      return aFinite ? -1 : 1;
    }
    if (aFinite && bFinite) {
      const effA = effectiveRtt(a);
      const effB = effectiveRtt(b);
      if (effA !== effB) {
        return effA - effB;
      }
      if (a.avgRttMs !== b.avgRttMs) {
        return a.avgRttMs - b.avgRttMs;
      }
      if (a.maxRttMs !== b.maxRttMs) {
        return a.maxRttMs - b.maxRttMs;
      }
    } else if (a.isHidden !== b.isHidden) {
      return a.isHidden ? 1 : -1;
    }
    if (a.isCurrentBroadcaster !== b.isCurrentBroadcaster) {
      return a.isCurrentBroadcaster ? -1 : 1;
    }
    return a.clientId.localeCompare(b.clientId);
  });

  const eligibleScores = options.isEligibleCandidate
    ? scores.filter((s) => options.isEligibleCandidate!(s.clientId))
    : scores;

  const best = eligibleScores[0] ?? null;
  if (!best) {
    return {
      scores,
      bestCandidateId: null,
      recommendedBroadcasterId: null,
    };
  }

  const incumbent =
    currentBroadcasterId !== null
      ? scores.find((s) => s.clientId === currentBroadcasterId) ?? null
      : null;

  if (!incumbent) {
    return {
      scores,
      bestCandidateId: best.clientId,
      recommendedBroadcasterId: best.clientId,
      reason: 'no-broadcaster',
    };
  }

  if (best.clientId === incumbent.clientId) {
    return {
      scores,
      bestCandidateId: best.clientId,
      recommendedBroadcasterId: null,
    };
  }

  // Need at least 2 peers in the room and some observed connectivity data
  // before recommending a live handoff.
  if (totalOtherPeers === 0 || best.reachableCount === 0) {
    return {
      scores,
      bestCandidateId: best.clientId,
      recommendedBroadcasterId: null,
    };
  }

  // Case 1: Strict direct-reachability improvement (e.g. incumbent cannot
  // directly reach one or more peers that the candidate can directly reach).
  if (best.reachableCount > incumbent.reachableCount) {
    return {
      scores,
      bestCandidateId: best.clientId,
      recommendedBroadcasterId: best.clientId,
      reason: 'better-reachability',
    };
  }

  // Case 2: Equal full reachability — only switch if candidate's effective RTT
  // (including any hidden-tab penalty) beats the incumbent by BOTH the relative
  // and absolute hysteresis thresholds.
  if (
    best.reachableCount === incumbent.reachableCount &&
    best.measuredCount === totalOtherPeers &&
    incumbent.measuredCount === totalOtherPeers &&
    Number.isFinite(best.avgRttMs) &&
    Number.isFinite(incumbent.avgRttMs)
  ) {
    const bestEff = effectiveRtt(best);
    const incumbentEff = effectiveRtt(incumbent);
    const improvementMs = incumbentEff - bestEff;
    const relativeImprovement =
      incumbentEff > 0 ? improvementMs / incumbentEff : 0;
    if (improvementMs >= minAbsolute && relativeImprovement >= minRelative) {
      return {
        scores,
        bestCandidateId: best.clientId,
        recommendedBroadcasterId: best.clientId,
        reason: 'better-rtt',
      };
    }
  }

  return {
    scores,
    bestCandidateId: best.clientId,
    recommendedBroadcasterId: null,
  };
}
