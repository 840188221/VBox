// SPDX-License-Identifier: GPL-3.0-only
// Fixed metadata only. Never copy a URL, certificate, hostname or error message.

export type NetworkReason =
  | 'dns'
  | 'tls'
  | 'timeout'
  | 'refused'
  | 'reset'
  | 'unreachable'
  | 'cancelled'
  | ''

export function networkDiagnostic(error: unknown): NetworkReason {
  const e = (error || {}) as { message?: unknown; network_reason?: unknown; code?: unknown }
  // Node 0.12 hostname mismatches have no error.code. Classify only this fixed
  // native prefix; never return the message, which contains the upstream host.
  if (/^Hostname\/IP doesn't match certificate's altnames:/.test(String(e.message || ''))) {
    return 'tls'
  }
  const reason = e.network_reason
  if (
    reason === 'dns' ||
    reason === 'tls' ||
    reason === 'timeout' ||
    reason === 'refused' ||
    reason === 'reset' ||
    reason === 'unreachable' ||
    reason === 'cancelled'
  ) {
    return reason
  }
  const code = e.code
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_FAIL') return 'dns'
  if (
    code === 'CERT_HAS_EXPIRED' ||
    code === 'CERT_NOT_YET_VALID' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  ) {
    return 'tls'
  }
  if (code === 'UPSTREAM_TIMEOUT' || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
    return 'timeout'
  }
  if (code === 'ECONNREFUSED') return 'refused'
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'reset'
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'ENETDOWN') return 'unreachable'
  return ''
}
