export interface EmailMessage {
  to: string;
  subject: string;
  body: string;
}

const outbox: EmailMessage[] = [];

export function sendEmail(to: string, subject: string, body: string): EmailMessage {
  const message = { to, subject, body };
  outbox.push(message);
  return message;
}

export function sentTo(to: string): EmailMessage[] {
  return outbox.filter((m) => m.to === to);
}
