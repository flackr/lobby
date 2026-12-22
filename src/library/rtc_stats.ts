import type { RTCStatsReportEntry } from '../common/interfaces.ts';

export function extractTurnUrls(iceServers?: readonly RTCIceServer[]): string[] {
  if (!iceServers || iceServers.length === 0) {
    return [];
  }
  const urls: string[] = [];
  for (const server of iceServers) {
    const rawList = Array.isArray(server.urls) ? server.urls : [server.urls];
    for (const raw of rawList) {
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (/^turns?:/i.test(trimmed)) {
          urls.push(trimmed);
        }
      }
    }
  }
  return urls;
}

function normalizeTurnUrlForMatch(url: string): string {
  return url.trim().toLowerCase().split('?')[0];
}

function findActiveCandidatePair(
  report: Iterable<[string, RTCStatsReportEntry]>
): {
  localCandidate?: RTCStatsReportEntry;
  remoteCandidate?: RTCStatsReportEntry;
} {
  const entries = new Map<string, RTCStatsReportEntry>();
  let selectedPairId: string | undefined;
  let fallbackSucceededPair: RTCStatsReportEntry | undefined;

  for (const [id, stat] of report) {
    if (!stat) continue;
    entries.set(id, stat);
    if (stat.type === 'transport' && stat.selectedCandidatePairId) {
      selectedPairId = stat.selectedCandidatePairId;
    } else if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
      if (stat.nominated || !fallbackSucceededPair) {
        fallbackSucceededPair = stat;
      }
    }
  }

  const activePair =
    (selectedPairId ? entries.get(selectedPairId) : undefined) ??
    fallbackSucceededPair;
  if (!activePair) {
    return {};
  }

  return {
    localCandidate: activePair.localCandidateId
      ? entries.get(activePair.localCandidateId)
      : undefined,
    remoteCandidate: activePair.remoteCandidateId
      ? entries.get(activePair.remoteCandidateId)
      : undefined,
  };
}

/**
 * Returns true if the active ICE candidate pair uses ANY TURN relay candidate
 * (`candidateType === 'relay'`), regardless of whether it is server-hosted or BYO TURN.
 */
export function isReportAnyTurnRelayed(
  report: Iterable<[string, RTCStatsReportEntry]>
): boolean {
  const { localCandidate, remoteCandidate } = findActiveCandidatePair(report);
  return (
    localCandidate?.candidateType === 'relay' ||
    remoteCandidate?.candidateType === 'relay'
  );
}

/**
 * Inspects an `RTCStatsReport` to determine whether the active selected
 * ICE candidate pair is traversing a server-hosted TURN relay (`candidateType === 'relay'`).
 *
 * When `serverTurnUrls` is provided:
 * - Returns `false` if `serverTurnUrls` is empty (meaning no server-hosted
 *   TURN servers were configured for this subsystem, so any relay candidate
 *   came from a site-author BYO TURN server).
 * - When `local-candidate.url` is populated by the browser, verifies that it
 *   matches one of `serverTurnUrls`.
 */
export function isReportServerTurnRelayed(
  report: Iterable<[string, RTCStatsReportEntry]>,
  serverTurnUrls: readonly string[]
): boolean {
  if (serverTurnUrls.length === 0) {
    return false;
  }
  const { localCandidate, remoteCandidate } = findActiveCandidatePair(report);

  const isLocalRelay = localCandidate?.candidateType === 'relay';
  const isRemoteRelay = remoteCandidate?.candidateType === 'relay';
  if (!isLocalRelay && !isRemoteRelay) {
    return false;
  }

  if (
    isLocalRelay &&
    typeof localCandidate?.url === 'string' &&
    localCandidate.url.trim()
  ) {
    const candidateBase = normalizeTurnUrlForMatch(localCandidate.url);
    const matchesServer = serverTurnUrls.some(
      (serverUrl) => normalizeTurnUrlForMatch(serverUrl) === candidateBase
    );
    return matchesServer;
  }

  return true;
}
