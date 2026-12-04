declare module "nodemailer" {
  export interface SmtpTransportOptions {
    host: string;
    port: number;
    secure?: boolean;
    requireTLS?: boolean;
    ignoreTLS?: boolean;
    auth?: {
      user: string;
      pass: string;
    };
    connectionTimeout?: number;
    greetingTimeout?: number;
    socketTimeout?: number;
  }

  export interface SendMailOptions {
    from: string;
    to: string;
    subject: string;
    text: string;
  }

  export interface Transporter {
    sendMail(options: SendMailOptions): Promise<unknown>;
    close?: () => void;
  }

  export function createTransport(options: SmtpTransportOptions): Transporter;
}
