import { type AddressInfo, createServer, type Socket } from "node:net";

export interface CapturedSmtpMessage {
  readonly mailFrom: string;
  readonly rcptTo: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly raw: string;
}

export interface SmtpTestStub {
  readonly host: string;
  readonly port: number;
  readonly from: string;
  readonly messages: readonly CapturedSmtpMessage[];
  waitForMessage(
    predicate?: (message: CapturedSmtpMessage) => boolean,
    timeoutMs?: number,
  ): Promise<CapturedSmtpMessage>;
  setRejectNextSend(reject: boolean): void;
  clearMessages(): void;
  stop(): Promise<void>;
}

function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    if (
      unfolded[i] === "=" &&
      i + 2 < unfolded.length &&
      /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))
    ) {
      bytes.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(unfolded.charCodeAt(i));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function parseRawSmtpMessage(
  mailFrom: string,
  rcptTo: readonly string[],
  raw: string,
): CapturedSmtpMessage {
  const separatorMatch = raw.match(/\r?\n\r?\n/);
  const headerBlock = separatorMatch ? raw.slice(0, separatorMatch.index) : raw;
  const rawBody = separatorMatch
    ? raw.slice((separatorMatch.index ?? 0) + separatorMatch[0].length)
    : "";

  const headers = new Map<string, string>();
  const unfoldedHeaders = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfoldedHeaders.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers.set(name, value);
  }

  const encoding = (headers.get("content-transfer-encoding") ?? "").toLowerCase();
  let text = rawBody;
  if (encoding === "quoted-printable") {
    text = decodeQuotedPrintable(rawBody);
  } else if (encoding === "base64") {
    text = Buffer.from(rawBody.replace(/\s+/g, ""), "base64").toString("utf8");
  }

  return {
    mailFrom,
    rcptTo: [...rcptTo],
    subject: headers.get("subject") ?? "",
    text,
    raw,
  };
}

function extractAngleAddress(commandArg: string): string {
  const match = commandArg.match(/<([^>]*)>/);
  return (match?.[1] ?? commandArg).trim();
}

export async function startSmtpTestStub(options?: {
  readonly from?: string;
}): Promise<SmtpTestStub> {
  const from = options?.from ?? "noreply@openstudy.test";
  const messages: CapturedSmtpMessage[] = [];
  const sockets = new Set<Socket>();
  const waiters: Array<{
    readonly predicate: (message: CapturedSmtpMessage) => boolean;
    readonly resolve: (message: CapturedSmtpMessage) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];
  let rejectNextSend = false;

  function recordMessage(message: CapturedSmtpMessage): void {
    messages.push(message);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter?.predicate(message)) {
        clearTimeout(waiter.timer);
        waiters.splice(i, 1);
        waiter.resolve(message);
      }
    }
  }

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {
      // Ignore abrupt client disconnects during test teardown.
    });
    socket.on("close", () => {
      sockets.delete(socket);
    });

    let buffer = "";
    let inData = false;
    let mailFrom = "";
    let rcptTo: string[] = [];
    let dataLines: string[] = [];

    socket.write("220 localhost ESMTP openstudy-smtp-stub\r\n");

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");

      while (true) {
        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) break;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);

        if (inData) {
          if (line === ".") {
            inData = false;
            const raw = dataLines.join("\r\n");
            dataLines = [];
            if (rejectNextSend) {
              rejectNextSend = false;
              socket.write("554 5.7.1 Simulated SMTP delivery failure\r\n");
            } else {
              recordMessage(parseRawSmtpMessage(mailFrom, rcptTo, raw));
              socket.write("250 2.0.0 OK\r\n");
            }
            mailFrom = "";
            rcptTo = [];
          } else {
            // RFC 5321 dot-unstuffing
            dataLines.push(line.startsWith("..") ? line.slice(1) : line);
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO")) {
          socket.write("250-localhost\r\n250 SIZE 10485760\r\n");
        } else if (upper.startsWith("HELO")) {
          socket.write("250 localhost\r\n");
        } else if (upper.startsWith("MAIL FROM:")) {
          mailFrom = extractAngleAddress(line.slice("MAIL FROM:".length));
          rcptTo = [];
          socket.write("250 2.1.0 OK\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          rcptTo.push(extractAngleAddress(line.slice("RCPT TO:".length)));
          socket.write("250 2.1.5 OK\r\n");
        } else if (upper === "DATA") {
          inData = true;
          dataLines = [];
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "RSET") {
          mailFrom = "";
          rcptTo = [];
          dataLines = [];
          socket.write("250 2.0.0 OK\r\n");
        } else if (upper === "NOOP") {
          socket.write("250 2.0.0 OK\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          socket.write("502 5.5.1 Command not implemented\r\n");
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;

  return {
    host: "127.0.0.1",
    port: address.port,
    from,
    messages,
    waitForMessage(predicate = () => true, timeoutMs = 10_000): Promise<CapturedSmtpMessage> {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise<CapturedSmtpMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((entry) => entry.resolve === resolve);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error(`Timed out waiting for SMTP message after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    setRejectNextSend(reject: boolean): void {
      rejectNextSend = reject;
    },
    clearMessages(): void {
      messages.length = 0;
    },
    async stop(): Promise<void> {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("SMTP test stub stopped before a matching message arrived"));
      }
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
