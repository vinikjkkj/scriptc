import type { OutgoingHttpHeaders, IncomingHttpHeaders } from 'http';

export interface ProxyAuthResponse {
  headers: OutgoingHttpHeaders;
}
export type OnProxyAuthCallback = (params: {
  response: { statusCode: number; headers: IncomingHttpHeaders };
  scheme: string;
}) => Promise<ProxyAuthResponse>;

export function createNegotiateAuth(): OnProxyAuthCallback {
  return async () => ({ headers: {} });
}
