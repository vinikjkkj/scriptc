// The https forms of the same choice: https.request and https.get with one of two https.Agent subclasses as `agent`.
import * as https from "node:https";
import * as tls from "node:tls";
import type { Duplex } from "node:stream";

const key = "-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIBRbyFqnFoJ1Ptp+e85J1kZdfXOgZC3AVhuknG4vCdFHoAoGCCqGSM49\nAwEHoUQDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm1NbM/MS8\nrX5FWa5axU0LtFgID7zztcQs9kF18ACXrA==\n-----END EC PRIVATE KEY-----\n";
const cert = "-----BEGIN CERTIFICATE-----\nMIIB0jCCAXigAwIBAgIUQ5nO7P8omev2Wtrf+4VkXVcHca8wCgYIKoZIzj0EAwIw\nGzEZMBcGA1UEAwwQdHNuYXRpdmUgdGVzdCBDQTAgFw0yNjA3MTYyMDM3MDhaGA8y\nMTI2MDYyMjIwMzcwOFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C\nAQYIKoZIzj0DAQcDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm\n1NbM/MS8rX5FWa5axU0LtFgID7zztcQs9kF18ACXrKOBnjCBmzAJBgNVHRMEAjAA\nMAsGA1UdDwQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAsBgNVHREEJTAjggls\nb2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwHQYDVR0OBBYEFEd3Olw5\nl3MYObGKBheMvKX+obJeMB8GA1UdIwQYMBaAFPshJbeBgppdQm5lhrY6sPogFlsF\nMAoGCCqGSM49BAMCA0gAMEUCIQCP7PdVl7Ypk341DahJ0clD8EyY20r3s2qgXI+l\n56OBTwIga88H3XE/9nagiF1pNHG6LtP6cnykORufpW8/KKi9hm8=\n-----END CERTIFICATE-----\n";

type Created = (err: Error | null, socket: Duplex) => void;

let firstPort = 0;
let secondPort = 0;

const first = https.createServer({ key, cert }, (q, r) => { r.end("first " + q.url); });
const second = https.createServer({ key, cert }, (q, r) => { r.end("second " + q.url); });

class First extends https.Agent {
  made = 0;
  createConnection(_options: https.RequestOptions, _callback?: Created): Duplex | null | undefined {
    this.made++;
    return tls.connect({ host: "127.0.0.1", port: firstPort, rejectUnauthorized: false });
  }
}

class Second extends https.Agent {
  made = 0;
  createConnection(_options: https.RequestOptions, _callback?: Created): Duplex | null | undefined {
    this.made++;
    return tls.connect({ host: "127.0.0.1", port: secondPort, rejectUnauthorized: false });
  }
}

function read(label: string, done: () => void): (res: import("node:http").IncomingMessage) => void {
  return (res) => {
    let body = "";
    res.on("data", (d: Buffer) => (body += d.toString()));
    res.on("end", () => {
      console.log(label, res.statusCode, body);
      done();
    });
  };
}

async function main(): Promise<void> {
  for (const other of [false, true]) {
    const agent: First | Second = other ? new Second() : new First();
    // neither server is at this address: the answer names the class that dialed
    await new Promise<void>((done) => { https.get("https://127.0.0.1:1/get", { agent }, read("get", done)); });
    await new Promise<void>((done) => { https.request({ host: "127.0.0.1", port: 1, path: "/request", agent }, read("request", done)).end(); });
    console.log("made", agent.made, agent instanceof First, agent instanceof Second);
  }
  process.exit(0);
}

first.listen(0, "127.0.0.1", () => {
  firstPort = (first.address() as import("node:net").AddressInfo).port;
  second.listen(0, "127.0.0.1", () => {
    secondPort = (second.address() as import("node:net").AddressInfo).port;
    void main();
  });
});
