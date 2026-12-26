export class Sock {
  url: string;
  readyState = 0;
  onmessage: ((e: string) => void) | null = null;
  constructor(url: string, protocols?: string, opts?: { agent?: string }) {
    this.url = url + " " + String(protocols) + " " + String(opts?.agent);
  }
  send(data: string): void {
    this.readyState++;
    if (this.onmessage) this.onmessage("echo " + data);
  }
}
export default Sock;
