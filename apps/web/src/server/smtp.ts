import { createTransport } from "nodemailer";
import type { SecretStore, SmtpConfig } from "./config";

export interface OutgoingMailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export type MailSender = (message: OutgoingMailMessage) => Promise<void>;

export function createSmtpMailSender(smtp: SmtpConfig, secrets: SecretStore): MailSender {
  const password = secrets.getSmtpPassword();
  const transporter = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.tlsMode === "smtps",
    requireTLS: smtp.tlsMode === "starttls",
    ignoreTLS: smtp.tlsMode === "none",
    auth:
      smtp.username && password
        ? {
            user: smtp.username,
            pass: password,
          }
        : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  return async (message) => {
    await transporter.sendMail({
      from: smtp.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
  };
}
