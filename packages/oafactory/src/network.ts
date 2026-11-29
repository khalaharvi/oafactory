import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

/**
 * When a host has IPv6 and IPv4 addresses, Node tries each in turn and gives
 * every attempt 250 ms by default. On a network where IPv6 does not work and
 * IPv4 is a little slow, every attempt runs out of time and the request fails
 * with ETIMEDOUT, although the host is reachable. Measured on one such network:
 * 5 of 12 requests to api.anthropic.com failed at 250 ms, none at 2 s. Only
 * ever raises the value, so a larger one set with
 * --network-family-autoselection-attempt-timeout is kept.
 */
export const CONNECT_ATTEMPT_MS = 2000;

export function widenConnectAttempts(ms = CONNECT_ATTEMPT_MS): number {
  if (getDefaultAutoSelectFamilyAttemptTimeout() < ms) setDefaultAutoSelectFamilyAttemptTimeout(ms);
  return getDefaultAutoSelectFamilyAttemptTimeout();
}
