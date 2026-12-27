// Back off per account. Editing and focus changes must not reset an outage timer.
export function syncRetryDelay(failures) {
  return [30_000, 120_000, 600_000, 1_800_000][Math.min(failures, 3)];
}

export function syncDecision(local, remote) {
  if (remote.kind === 'ok' && JSON.stringify(local.state) === JSON.stringify(remote.data)) return 'current';
  if (remote.kind === 'empty' && local.remoteRev !== null) return 'conflict';
  if (!local.pending) return remote.kind === 'ok' ? 'download' : 'current';
  return local.remoteRev === (remote.rev ?? null) ? 'upload' : 'conflict';
}
