// Public page where anyone can check a certificate (apps/web route /verify/[id]).
export function certificateVerifyUrl(webBaseUrl: string, certificateId: string): string {
  return `${webBaseUrl}/verify/${encodeURIComponent(certificateId)}`;
}
